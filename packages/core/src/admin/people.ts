/**
 * Il pannello della piattaforma (ADR-099): le persone. «Cerca per email» porta alla scheda (l'email
 * non va mai nell'indirizzo della pagina); la scheda va nel registro (una volta ogni 10 minuti). Le
 * modifiche passano dai nuclei `…Tx` condivisi con la CLI, con `via: 'platform-panel'`. Mai su sé
 * stessi né su un altro amministratore: sospendere, riattivare e azzerare la verifica in due passaggi
 * (`platformPersonBlocker`).
 */
import { getDb, withSystemContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  isUuid,
  platformMemberSchema,
  platformPersonBlocker,
  platformPersonSearchSchema,
  platformTwoFactorResetSchema,
  toFieldErrors,
} from '@floral/domain';
import { userIdWithEmailTx } from '../customer-email';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import {
  addUserToTenantTx,
  confirmUserEmailTx,
  logTwoFactorReset,
  logUserAccessConfirmed,
  logUserStatusChanged,
  parsePlatformStatusChange,
  resetUserTwoFactorTx,
  setUserStatusTx,
  type PlatformMembershipResult,
  type PlatformStatusAction,
  type ResetTwoFactorResult,
  type UserStatusResult,
} from '../platform/users';
import { assertPlatformContext, type PlatformContext } from './context';
import { panelOperatorTx, recordPlatformViewTx } from './internals';

/** «Cerca per email»: la persona con quell'email (senza badare alle maiuscole), o null. */
export async function findPlatformPersonByEmail(
  pctx: PlatformContext,
  email: unknown,
): Promise<string | null> {
  assertPlatformContext(pctx);
  const parsed = platformPersonSearchSchema.safeParse({ email });
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  return withSystemContext(
    getDb(),
    { reason: 'platform: ricerca di una persona per email (pannello)' },
    (tx) => userIdWithEmailTx(tx, parsed.data.email),
  );
}

export interface PlatformPersonMembershipDto {
  readonly membershipId: string;
  readonly tenantId: string;
  readonly tenantSlug: string;
  readonly tenantName: string;
  readonly tenantStatus: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  readonly role: 'OWNER' | 'MANAGER' | 'STAFF';
  readonly status: 'ACTIVE' | 'SUSPENDED';
}

export interface PlatformPersonDto {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly twoFactorEnabled: boolean;
  /** Entra con email e password (altrimenti solo con Google). */
  readonly hasPassword: boolean;
  readonly status: 'ACTIVE' | 'SUSPENDED';
  readonly platformRole: 'NONE' | 'SUPER_ADMIN';
  readonly createdAt: Date;
  /** Ultima attività: l'ultima sessione usata; null = nessuna sessione aperta. */
  readonly lastActiveAt: Date | null;
  readonly memberships: readonly PlatformPersonMembershipDto[];
  /** Perché il pannello non la sospende né le azzera la verifica; null = si può. */
  readonly blocker: 'platform_person_self' | 'platform_person_admin' | null;
}

/** La scheda di una persona; un id sconosciuto è un 404. Aprirla va nel registro. */
export async function getPlatformPerson(
  pctx: PlatformContext,
  userId: string,
  now: Date = new Date(),
): Promise<PlatformPersonDto> {
  assertPlatformContext(pctx);
  if (!isUuid(userId)) throw new NotFoundError('User');
  const person = await withSystemContext(
    getDb(),
    { reason: 'platform: scheda di una persona (pannello)' },
    async (tx): Promise<PlatformPersonDto | null> => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          name: true,
          email: true,
          emailVerified: true,
          twoFactorEnabled: true,
          status: true,
          platformRole: true,
          createdAt: true,
          accounts: { where: { providerId: 'credential' }, select: { id: true }, take: 1 },
          sessions: { orderBy: { updatedAt: 'desc' }, select: { updatedAt: true }, take: 1 },
        },
      });
      if (!user) return null;
      const memberships = await tx.membership.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          role: true,
          status: true,
          tenant: { select: { id: true, slug: true, displayName: true, status: true } },
        },
      });
      await recordPlatformViewTx(
        tx,
        pctx,
        { action: AUDIT_ACTIONS.platformPersonViewed, entityType: 'User', entityId: userId },
        now,
      );
      return {
        id: user.id,
        name: user.name,
        email: user.email,
        emailVerified: user.emailVerified,
        twoFactorEnabled: user.twoFactorEnabled,
        hasPassword: user.accounts.length > 0,
        status: user.status,
        platformRole: user.platformRole,
        createdAt: user.createdAt,
        lastActiveAt: user.sessions[0]?.updatedAt ?? null,
        memberships: memberships.map((membership) => ({
          membershipId: membership.id,
          tenantId: membership.tenant.id,
          tenantSlug: membership.tenant.slug,
          tenantName: membership.tenant.displayName,
          tenantStatus: membership.tenant.status,
          role: membership.role,
          status: membership.status,
        })),
        blocker: platformPersonBlocker({
          actorUserId: pctx.userId,
          targetUserId: user.id,
          targetIsPlatformAdmin: user.platformRole !== 'NONE',
        }),
      };
    },
  );
  if (!person) throw new NotFoundError('User');
  return person;
}

/** La persona su cui si agisce: deve esistere (404) ed essere attiva. */
async function activePersonTx(tx: TransactionClient, userId: string): Promise<string> {
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: { id: true, status: true },
  });
  if (!user) throw new NotFoundError('User');
  if (user.status !== 'ACTIVE') throw new ConflictError('platform_person_not_active');
  return user.id;
}

/** «Conferma l'email»: false se era già confermata. */
export async function confirmPlatformPersonEmail(
  pctx: PlatformContext,
  userId: string,
): Promise<{ readonly userId: string; readonly emailConfirmed: boolean }> {
  assertPlatformContext(pctx);
  if (!isUuid(userId)) throw new NotFoundError('User');
  const result = await withSystemContext(
    getDb(),
    { reason: 'platform: email confermata dal pannello' },
    async (tx) => {
      const actor = await panelOperatorTx(tx, pctx);
      const id = await activePersonTx(tx, userId);
      return { userId: id, emailConfirmed: await confirmUserEmailTx(tx, actor, id) };
    },
  );
  logUserAccessConfirmed({ ...result, membership: null });
  return result;
}

/**
 * «Aggiungi a una fioreria» (indirizzo e ruolo, mai titolare): una fioreria che non c'è o non è attiva
 * è un errore del campo; chi è già nel team resta col suo ruolo.
 */
export async function addPlatformPersonToShop(
  pctx: PlatformContext,
  userId: string,
  raw: unknown,
): Promise<PlatformMembershipResult> {
  assertPlatformContext(pctx);
  if (!isUuid(userId)) throw new NotFoundError('User');
  const parsed = platformMemberSchema.safeParse(raw ?? {});
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const result = await withSystemContext(
    getDb(),
    { reason: 'platform: persona aggiunta a una fioreria dal pannello' },
    async (tx) => {
      const actor = await panelOperatorTx(tx, pctx);
      const id = await activePersonTx(tx, userId);
      const tenant = await tx.tenant.findUnique({
        where: { slug: parsed.data.tenantSlug },
        select: { id: true, slug: true, status: true },
      });
      if (!tenant || tenant.status !== 'ACTIVE') {
        throw new ValidationError({ tenantSlug: 'invalid' });
      }
      return addUserToTenantTx(tx, actor, id, tenant, parsed.data.role);
    },
  );
  logUserAccessConfirmed({ userId, emailConfirmed: false, membership: result });
  return result;
}

/**
 * «Azzera la verifica in due passaggi», solo con «Ho verificato chi è»: toglie la verifica e chiude
 * tutte le sessioni. Mai a sé stessi (si rientra con la riserva su GitHub) né a un altro
 * amministratore.
 */
export async function resetPlatformPersonTwoFactor(
  pctx: PlatformContext,
  userId: string,
  raw: unknown,
): Promise<ResetTwoFactorResult> {
  assertPlatformContext(pctx);
  if (!isUuid(userId)) throw new NotFoundError('User');
  const parsed = platformTwoFactorResetSchema.safeParse(raw ?? {});
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const result = await withSystemContext(
    getDb(),
    { reason: 'platform: verifica in due passaggi tolta dal pannello' },
    async (tx) => {
      const actor = await panelOperatorTx(tx, pctx);
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, platformRole: true },
      });
      if (!user) throw new NotFoundError('User');
      const blocker = platformPersonBlocker({
        actorUserId: pctx.userId,
        targetUserId: user.id,
        targetIsPlatformAdmin: user.platformRole !== 'NONE',
      });
      if (blocker) throw new ConflictError(blocker);
      return resetUserTwoFactorTx(tx, actor, user.id);
    },
  );
  logTwoFactorReset(result);
  return result;
}

async function changePersonStatus(
  pctx: PlatformContext,
  userId: string,
  action: PlatformStatusAction,
  raw: unknown,
): Promise<UserStatusResult> {
  if (!isUuid(userId)) throw new NotFoundError('User');
  const change = parsePlatformStatusChange(action, raw);
  const result = await withSystemContext(
    getDb(),
    { reason: `platform: persona ${action === 'suspend' ? 'sospesa' : 'riattivata'} dal pannello` },
    async (tx) => setUserStatusTx(tx, await panelOperatorTx(tx, pctx), userId, change),
  );
  logUserStatusChanged(result);
  return result;
}

/** «Sospendi» (con il motivo, solo per il registro): le sue sessioni si chiudono; nessuna email. */
export async function suspendPlatformPerson(
  pctx: PlatformContext,
  userId: string,
  raw: unknown,
): Promise<UserStatusResult> {
  assertPlatformContext(pctx);
  return changePersonStatus(pctx, userId, 'suspend', raw);
}

/** «Riattiva»: la persona torna a entrare (con il suo accesso di sempre). */
export async function reactivatePlatformPerson(
  pctx: PlatformContext,
  userId: string,
  raw: unknown,
): Promise<UserStatusResult> {
  assertPlatformContext(pctx);
  return changePersonStatus(pctx, userId, 'reactivate', raw);
}
