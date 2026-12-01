/**
 * Il pannello della piattaforma (ADR-099): il registro. Gli eventi senza fioreria (sicurezza e
 * piattaforma) e le operazioni della piattaforma dentro le fiorerie, dalla CLI di GitHub o dal
 * pannello, dal più nuovo. Filtri: Tutto, Sicurezza (`security.*`), Modifiche (le operazioni della
 * piattaforma, senza le schede aperte). Per ogni riga chi, quando, cosa e quale fioreria.
 */
import { Prisma, getDb, withSystemContext } from '@floral/db';
import { AUDIT_ACTIONS, type PlatformLogKind, type parsePlatformLogQuery } from '@floral/domain';
import { assertPlatformContext, type PlatformContext } from './context';
import {
  PLATFORM_LOG_ROWS,
  pageOf,
  pageWindow,
  resolveLogRowsTx,
  type AuditRowForLog,
  type PlatformLogRowDto,
  type PlatformPage,
} from './internals';

export type PlatformLogQuery = ReturnType<typeof parsePlatformLogQuery>;

const VIEW_ACTIONS = [AUDIT_ACTIONS.platformTenantViewed, AUDIT_ACTIONS.platformPersonViewed];

function kindFilter(kind: PlatformLogKind): Prisma.Sql {
  switch (kind) {
    case 'security':
      return Prisma.sql`${PLATFORM_LOG_ROWS} AND action LIKE 'security.%'`;
    case 'changes':
      return Prisma.sql`("metadata" ->> 'via') IN ('platform-cli', 'platform-panel')
        AND action NOT IN (${Prisma.join(VIEW_ACTIONS)})`;
    default:
      return PLATFORM_LOG_ROWS;
  }
}

/** Una pagina del registro (25 righe), dal più nuovo. */
export async function listPlatformLog(
  pctx: PlatformContext,
  query: PlatformLogQuery,
): Promise<PlatformPage<PlatformLogRowDto>> {
  assertPlatformContext(pctx);
  const filter = kindFilter(query.kind);
  const { skip, take } = pageWindow(query.page);
  return withSystemContext(
    getDb(),
    { reason: 'platform: registro della piattaforma (pannello)' },
    async (tx) => {
      const counted = await tx.$queryRaw<{ total: number }[]>`
        SELECT count(*)::integer AS total FROM "AuditLog" WHERE ${filter}`;
      const rows = await tx.$queryRaw<AuditRowForLog[]>`
        SELECT id, "createdAt", action, "actorUserId", "tenantId", "entityType", "entityId", metadata
        FROM "AuditLog"
        WHERE ${filter}
        ORDER BY "createdAt" DESC, id DESC
        LIMIT ${take} OFFSET ${skip}`;
      return pageOf(await resolveLogRowsTx(tx, rows), counted[0]?.total ?? 0, query.page);
    },
  );
}
