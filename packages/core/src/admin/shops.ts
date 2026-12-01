/**
 * Il pannello della piattaforma (ADR-099): le fiorerie.
 *
 *  - L'elenco (fra fiorerie) si legge nel contesto di sistema.
 *  - La scheda di UNA fioreria si legge con la RLS accesa, nel contesto di quella fioreria senza
 *    persona (`withTenantContext({ tenantId, userId: null })`, come i lavori) e con i filtri
 *    espliciti: nessuna riga di un'altra fioreria. Aprirla va nel registro (una volta ogni 10 minuti).
 *  - Le modifiche (piano, crediti, sospensione) passano dai nuclei `…Tx` condivisi con la CLI, con
 *    l'amministratore ricontrollato nella transazione e `via: 'platform-panel'` nel registro.
 *  - Sospesa o riattivata, i titolari ricevono un'email dopo il commit, nella lingua del mercato e
 *    senza il motivo.
 */
import {
  getDb,
  withSystemContext,
  withTenantContext,
  type Prisma,
  type TransactionClient,
} from '@floral/db';
import {
  AUDIT_ACTIONS,
  PLATFORM_LIMITS,
  isUuid,
  platformCreditsSchema,
  platformPlanSchema,
  seatsUsed,
  toFieldErrors,
  type PlanCode,
  type PlatformTenantMode,
  type PlatformTenantStatus,
  type SubscriptionStatus,
  type parsePlatformShopQuery,
} from '@floral/domain';
import { tenantReactivatedEmail, tenantSuspendedEmail } from '../email-templates';
import { NotFoundError, ValidationError } from '../errors';
import { logger } from '../logger';
import type { Mailer } from '../mailer';
import {
  grantAiCreditsTx,
  logCreditsGranted,
  type GrantAiCreditsResult,
} from '../platform/ai-credits';
import {
  assertPeriodEndInFuture,
  assignTenantPlanTx,
  logPlanAssigned,
  type AssignPlanResult,
} from '../platform/plans';
import {
  logTenantStatusChanged,
  setTenantSuspensionTx,
  type TenantStatusResult,
} from '../platform/tenant-status';
import { parsePlatformStatusChange, type PlatformStatusAction } from '../platform/users';
import { aiQuotaForTenantTx, type AiQuotaDto } from '../services/ai-previews';
import { shopAssistantCreditsTx } from '../services/assistant-credits-internals';
import { tenantPlanTx, type TenantPlanDto } from '../services/billing';
import { assertPlatformContext, type PlatformContext } from './context';
import {
  PLATFORM_LOG_ROWS,
  pageOf,
  pageWindow,
  panelOperatorTx,
  recordPlatformViewTx,
  resolveLogRowsTx,
  type AuditRowForLog,
  type PlatformLogRowDto,
  type PlatformPage,
} from './internals';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Le operazioni della piattaforma mostrate nella scheda (le più recenti). */
const SHOP_HISTORY_ROWS = 20;

export type PlatformShopQuery = ReturnType<typeof parsePlatformShopQuery>;

export interface PlatformShopListItemDto {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly status: PlatformTenantStatus;
  readonly mode: PlatformTenantMode;
  readonly createdAt: Date;
  /** L'abbonamento registrato; null = mai assegnato (vale il piano predefinito). */
  readonly plan: {
    readonly code: PlanCode;
    readonly status: SubscriptionStatus;
    readonly until: Date | null;
  } | null;
  /** Persone attive nella squadra. */
  readonly members: number;
  readonly storePublished: boolean;
  /** «Eliminar florería» in corso (archiviata, cancellata davvero da `deleteAfter`). */
  readonly deletionPending: boolean;
}

/** L'elenco: ricerca per nome o indirizzo, filtri per stato e modo, 25 per pagina, dalla più nuova. */
export async function listPlatformShops(
  pctx: PlatformContext,
  query: PlatformShopQuery,
): Promise<PlatformPage<PlatformShopListItemDto>> {
  assertPlatformContext(pctx);
  const q = query.q.trim().slice(0, PLATFORM_LIMITS.searchMaxLength);
  const where: Prisma.TenantWhereInput = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.mode ? { mode: query.mode } : {}),
    ...(q
      ? {
          OR: [
            { displayName: { contains: q, mode: 'insensitive' } },
            { slug: { contains: q.toLowerCase() } },
          ],
        }
      : {}),
  };
  const { skip, take } = pageWindow(query.page);
  return withSystemContext(
    getDb(),
    { reason: 'platform: elenco delle fiorerie (pannello)' },
    async (tx) => {
      const total = await tx.tenant.count({ where });
      const rows = await tx.tenant.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
        select: {
          id: true,
          slug: true,
          displayName: true,
          status: true,
          mode: true,
          createdAt: true,
          deleteAfter: true,
          subscription: {
            select: { status: true, currentPeriodEnd: true, plan: { select: { code: true } } },
          },
          onlineStore: { select: { isPublished: true } },
          _count: { select: { memberships: { where: { status: 'ACTIVE' } } } },
        },
      });
      return pageOf(
        rows.map((row): PlatformShopListItemDto => ({
          id: row.id,
          slug: row.slug,
          name: row.displayName,
          status: row.status,
          mode: row.mode,
          createdAt: row.createdAt,
          plan: row.subscription
            ? {
                code: row.subscription.plan.code,
                status: row.subscription.status,
                until: row.subscription.currentPeriodEnd,
              }
            : null,
          members: row._count.memberships,
          storePublished: row.onlineStore?.isPublished ?? false,
          deletionPending: row.status === 'ARCHIVED' && row.deleteAfter !== null,
        })),
        total,
        query.page,
      );
    },
  );
}

export interface PlatformShopMemberDto {
  readonly membershipId: string;
  readonly userId: string;
  readonly name: string;
  readonly email: string;
  readonly role: 'OWNER' | 'MANAGER' | 'STAFF';
  /** Nella fioreria (disattivata dalla squadra = SUSPENDED). */
  readonly status: 'ACTIVE' | 'SUSPENDED';
  /** Il conto (sospeso dalla piattaforma = SUSPENDED). */
  readonly userStatus: 'ACTIVE' | 'SUSPENDED';
  readonly emailVerified: boolean;
  readonly twoFactorEnabled: boolean;
}

export interface PlatformShopDto {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly legalName: string | null;
  readonly contactEmail: string | null;
  readonly contactPhone: string | null;
  readonly country: string;
  readonly currency: string;
  readonly timezone: string;
  readonly status: PlatformTenantStatus;
  readonly mode: PlatformTenantMode;
  readonly createdAt: Date;
  /** «Eliminar florería» in corso: da quando si cancella davvero. */
  readonly deleteAfter: Date | null;
  /** Piano effettivo, funzioni e abbonamento registrato. */
  readonly plan: TenantPlanDto;
  /** Utenti: membri attivi e inviti in attesa, contro il limite del livello (null = nessuno). */
  readonly seats: { readonly used: number; readonly limit: number | null };
  /** Immagini con l'IA: comprese nel mese e usate, extra comprati, usati e rimasti. */
  readonly imageCredits: AiQuotaDto;
  /** Asistente de plantas: comprati dalla fioreria, dati ai contratti, ancora da dare. */
  readonly assistantCredits: {
    readonly purchased: number;
    readonly allocated: number;
    readonly available: number;
  };
  readonly counts: {
    /** Ordini degli ultimi 30 giorni (senza i borradores), e quanti online. */
    readonly ordersLast30Days: number;
    readonly onlineOrdersLast30Days: number;
    /** Clienti e prodotti non archiviati. */
    readonly customers: number;
    readonly catalogItems: number;
    /** Contratti di Floral Care e abbonamenti di consegne aperti (attivi o in pausa). */
    readonly careContracts: number;
    readonly deliverySubscriptions: number;
  };
  /** Il negozio online; null = mai configurato. */
  readonly store: {
    readonly published: boolean;
    readonly ordersEnabled: boolean;
    readonly designerEnabled: boolean;
  } | null;
  readonly team: readonly PlatformShopMemberDto[];
  /** Le operazioni della piattaforma sulla fioreria (CLI e pannello), dalla più recente. */
  readonly history: readonly PlatformLogRowDto[];
}

/** La scheda di una fioreria, letta nel suo contesto (RLS accesa); null se non esiste. */
async function readShopTx(
  tx: TransactionClient,
  tenantId: string,
  now: Date,
): Promise<PlatformShopDto | null> {
  const tenant = await tx.tenant.findFirst({
    where: { id: tenantId },
    select: {
      id: true,
      slug: true,
      displayName: true,
      legalName: true,
      contactEmail: true,
      contactPhone: true,
      marketCountry: true,
      currency: true,
      timezone: true,
      status: true,
      mode: true,
      createdAt: true,
      deleteAfter: true,
    },
  });
  if (!tenant) return null;
  const since = new Date(now.getTime() - 30 * DAY_MS);
  const orders = { tenantId, createdAt: { gte: since }, status: { not: 'DRAFT' as const } };
  const open = { in: ['ACTIVE' as const, 'PAUSED' as const] };
  const plan = await tenantPlanTx(tx, tenantId, now);
  const imageCredits = await aiQuotaForTenantTx(tx, { tenantId, timezone: tenant.timezone }, now);
  const assistant = await shopAssistantCreditsTx(tx, tenantId);
  // In fila: una transazione usa una connessione sola (ADR-053).
  const ordersLast30Days = await tx.order.count({ where: orders });
  const onlineOrdersLast30Days = await tx.order.count({ where: { ...orders, placedOnline: true } });
  const customers = await tx.customer.count({ where: { tenantId, status: 'ACTIVE' } });
  const catalogItems = await tx.catalogItem.count({ where: { tenantId, status: 'ACTIVE' } });
  const careContracts = await tx.customerSubscription.count({
    where: { tenantId, kind: 'CARE', status: open },
  });
  const deliverySubscriptions = await tx.customerSubscription.count({
    where: { tenantId, kind: 'DELIVERY', status: open },
  });
  const store = await tx.onlineStore.findFirst({
    where: { tenantId },
    select: { isPublished: true, ordersEnabled: true, designerEnabled: true },
  });
  const members = await tx.membership.findMany({
    where: { tenantId },
    orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      role: true,
      status: true,
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          status: true,
          emailVerified: true,
          twoFactorEnabled: true,
        },
      },
    },
  });
  const pendingInvitations = await tx.invitation.count({
    where: { tenantId, status: 'PENDING', expiresAt: { gt: now } },
  });
  const historyRows = await tx.$queryRaw<AuditRowForLog[]>`
    SELECT id, "createdAt", action, "actorUserId", "tenantId", "entityType", "entityId", metadata
    FROM "AuditLog"
    WHERE "tenantId" = ${tenantId}::uuid AND ${PLATFORM_LOG_ROWS}
    ORDER BY "createdAt" DESC, id DESC
    LIMIT ${SHOP_HISTORY_ROWS}`;
  return {
    id: tenant.id,
    slug: tenant.slug,
    name: tenant.displayName,
    legalName: tenant.legalName,
    contactEmail: tenant.contactEmail,
    contactPhone: tenant.contactPhone,
    country: tenant.marketCountry,
    currency: tenant.currency,
    timezone: tenant.timezone,
    status: tenant.status,
    mode: tenant.mode,
    createdAt: tenant.createdAt,
    deleteAfter: tenant.deleteAfter,
    plan,
    seats: {
      used: seatsUsed({
        activeMembers: members.filter((member) => member.status === 'ACTIVE').length,
        pendingInvitations,
      }),
      limit: plan.seatLimit,
    },
    imageCredits,
    assistantCredits: {
      purchased: assistant.purchased,
      allocated: assistant.allocated,
      available: Math.max(0, assistant.purchased - assistant.allocated),
    },
    counts: {
      ordersLast30Days,
      onlineOrdersLast30Days,
      customers,
      catalogItems,
      careContracts,
      deliverySubscriptions,
    },
    store: store
      ? {
          published: store.isPublished,
          ordersEnabled: store.ordersEnabled,
          designerEnabled: store.designerEnabled,
        }
      : null,
    team: members.map((member) => ({
      membershipId: member.id,
      userId: member.user.id,
      name: member.user.name,
      email: member.user.email,
      role: member.role,
      status: member.status,
      userStatus: member.user.status,
      emailVerified: member.user.emailVerified,
      twoFactorEnabled: member.user.twoFactorEnabled,
    })),
    history: await resolveLogRowsTx(tx, historyRows),
  };
}

/** La scheda di una fioreria; un id sconosciuto è un 404. Aprirla va nel registro. */
export async function getPlatformShop(
  pctx: PlatformContext,
  tenantId: string,
  now: Date = new Date(),
): Promise<PlatformShopDto> {
  assertPlatformContext(pctx);
  if (!isUuid(tenantId)) throw new NotFoundError('Tenant');
  const shop = await withTenantContext(getDb(), { tenantId, userId: null }, (tx) =>
    readShopTx(tx, tenantId, now),
  );
  if (!shop) throw new NotFoundError('Tenant');
  await withSystemContext(
    getDb(),
    { reason: 'platform: scheda di una fioreria aperta (pannello)' },
    (tx) =>
      recordPlatformViewTx(
        tx,
        pctx,
        { action: AUDIT_ACTIONS.platformTenantViewed, entityType: 'Tenant', entityId: tenantId },
        now,
      ),
  );
  return shop;
}

/** «Cambia piano»: livello, stato, «fino al» facoltativo, utenti extra e una nota (ADR-102). */
export async function changePlatformShopPlan(
  pctx: PlatformContext,
  tenantId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<AssignPlanResult> {
  assertPlatformContext(pctx);
  if (!isUuid(tenantId)) throw new NotFoundError('Tenant');
  const parsed = platformPlanSchema.safeParse(raw ?? {});
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  assertPeriodEndInFuture(parsed.data.until, now);
  const result = await withSystemContext(
    getDb(),
    { reason: `platform: piano ${parsed.data.planCode} dal pannello` },
    async (tx) =>
      assignTenantPlanTx(
        tx,
        await panelOperatorTx(tx, pctx),
        tenantId,
        {
          planCode: parsed.data.planCode,
          status: parsed.data.status,
          currentPeriodEnd: parsed.data.until,
          extraUsers: parsed.data.extraUsers ?? 0,
          note: parsed.data.note,
        },
        now,
      ),
  );
  logPlanAssigned(result);
  return result;
}

/** «Aggiungi crediti»: immagini con l'IA o domande dell'Asistente de plantas. */
export async function grantPlatformShopCredits(
  pctx: PlatformContext,
  tenantId: string,
  raw: unknown,
): Promise<GrantAiCreditsResult> {
  assertPlatformContext(pctx);
  if (!isUuid(tenantId)) throw new NotFoundError('Tenant');
  const parsed = platformCreditsSchema.safeParse(raw ?? {});
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const result = await withSystemContext(
    getDb(),
    { reason: `platform: ${parsed.data.units} crediti ${parsed.data.feature} dal pannello` },
    async (tx) => grantAiCreditsTx(tx, await panelOperatorTx(tx, pctx), tenantId, parsed.data),
  );
  logCreditsGranted(result);
  return result;
}

/** Le email ai titolari dopo una sospensione o una riattivazione. */
export interface PlatformShopMailDeps {
  readonly mailer: Mailer;
  /** Dove si entra (la scelta della fioreria, `/app`): il pulsante dell'email della riattivazione. */
  readonly appUrl: string;
  /** «Escríbenos»: il WhatsApp della piattaforma; null se non configurato. */
  readonly contactUrl: string | null;
}

/** I titolari che ricevono le email: attivi nella fioreria, conto attivo ed email confermata. */
async function ownerContactsTx(
  tx: TransactionClient,
  tenantId: string,
): Promise<readonly { readonly email: string; readonly name: string }[]> {
  const owners = await tx.membership.findMany({
    where: {
      tenantId,
      role: 'OWNER',
      status: 'ACTIVE',
      user: { status: 'ACTIVE', emailVerified: true },
    },
    orderBy: { createdAt: 'asc' },
    select: { user: { select: { email: true, name: true } } },
  });
  return owners.map((owner) => owner.user);
}

async function changeShopStatus(
  pctx: PlatformContext,
  tenantId: string,
  action: PlatformStatusAction,
  raw: unknown,
  mail: PlatformShopMailDeps | null,
): Promise<TenantStatusResult> {
  if (!isUuid(tenantId)) throw new NotFoundError('Tenant');
  const change = parsePlatformStatusChange(action, raw);
  const { result, owners } = await withSystemContext(
    getDb(),
    {
      reason: `platform: fioreria ${action === 'suspend' ? 'sospesa' : 'riattivata'} dal pannello`,
    },
    async (tx) => {
      const changed = await setTenantSuspensionTx(
        tx,
        await panelOperatorTx(tx, pctx),
        tenantId,
        change,
      );
      return { result: changed, owners: await ownerContactsTx(tx, tenantId) };
    },
  );
  logTenantStatusChanged(result);
  if (mail) {
    // Dopo il commit: un'email non partita non annulla la sospensione (né la riattivazione).
    for (const owner of owners) {
      try {
        await mail.mailer.send(
          result.status === 'SUSPENDED'
            ? tenantSuspendedEmail({
                to: owner.email,
                name: owner.name,
                tenantName: result.tenantName,
                contactUrl: mail.contactUrl,
              })
            : tenantReactivatedEmail({
                to: owner.email,
                name: owner.name,
                tenantName: result.tenantName,
                url: mail.appUrl,
              }),
        );
      } catch (error) {
        logger.warn({ err: error, tenantId }, 'email della sospensione non inviata');
      }
    }
  }
  return result;
}

/** «Sospendi la fioreria» (con il motivo, solo per il registro): solo una fioreria attiva. */
export async function suspendPlatformShop(
  pctx: PlatformContext,
  tenantId: string,
  raw: unknown,
  mail: PlatformShopMailDeps | null,
): Promise<TenantStatusResult> {
  assertPlatformContext(pctx);
  return changeShopStatus(pctx, tenantId, 'suspend', raw, mail);
}

/** «Riattiva»: solo una fioreria sospesa; torna tutto com'era. */
export async function reactivatePlatformShop(
  pctx: PlatformContext,
  tenantId: string,
  raw: unknown,
  mail: PlatformShopMailDeps | null,
): Promise<TenantStatusResult> {
  assertPlatformContext(pctx);
  return changeShopStatus(pctx, tenantId, 'reactivate', raw, mail);
}
