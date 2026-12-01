/**
 * Accesso di una persona senza l'email di conferma (richiesta del founder, 23/11/2026, ADR-050).
 * Finché il dominio email non è verificato su Resend, le email di conferma arrivano solo al
 * titolare dell'account Resend: l'amministratore della piattaforma conferma a mano l'email di una
 * persona che conosce (registrata da sola, con la sua password) e, se serve, la aggiunge a una
 * fioreria come manager o staff. Dalla CLI di piattaforma (ADR-021) o dal pannello (ADR-099), con
 * audit. Qui anche l'azzeramento della verifica in due passaggi (ADR-077) e la sospensione di una
 * persona (ADR-099).
 */
import { getDb, withSystemContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  PLATFORM_MEMBER_ROLES,
  normalizeEmail,
  platformPersonBlocker,
  platformReactivationSchema,
  platformSuspensionSchema,
  toFieldErrors,
} from '@floral/domain';
import { userIdWithEmailTx } from '../customer-email';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { logger } from '../logger';
import { cliActor, operatorByEmailTx, recordPlatformAuditTx, type PlatformActor } from './operator';

/** Ruoli che la piattaforma può dare: il proprietario nasce solo creando la propria fioreria. */
export { PLATFORM_MEMBER_ROLES };
export type PlatformMemberRole = (typeof PLATFORM_MEMBER_ROLES)[number];

function isPlatformMemberRole(value: string | null): value is PlatformMemberRole {
  return value !== null && (PLATFORM_MEMBER_ROLES as readonly string[]).includes(value);
}

export interface ConfirmUserInput {
  readonly operatorEmail: string;
  /** Email con cui la persona si è registrata. */
  readonly email: string;
  /** Fioreria a cui aggiungerla (indirizzo dopo /app/); assente = solo conferma dell'email. */
  readonly tenantSlug?: string | null;
  readonly role?: string | null;
}

export interface PlatformMembershipResult {
  readonly tenantSlug: string;
  readonly role: string;
  /** false = era già nel team (ruolo invariato). */
  readonly added: boolean;
}

export interface ConfirmUserResult {
  readonly userId: string;
  /** false = l'email era già confermata. */
  readonly emailConfirmed: boolean;
  readonly membership: PlatformMembershipResult | null;
}

/** «Conferma l'email»: false se era già confermata (nessun cambio, nessun registro). */
export async function confirmUserEmailTx(
  tx: TransactionClient,
  actor: PlatformActor,
  userId: string,
): Promise<boolean> {
  const updated = await tx.user.updateMany({
    where: { id: userId, emailVerified: false },
    data: { emailVerified: true },
  });
  if (updated.count === 0) return false;
  await recordPlatformAuditTx(tx, actor, {
    tenantId: null,
    action: AUDIT_ACTIONS.platformUserEmailConfirmed,
    entityType: 'User',
    entityId: userId,
  });
  return true;
}

/**
 * «Aggiungi a una fioreria» come gerente o staff: chi è già nel team resta col suo ruolo (si cambia
 * dalla pagina Equipo); chi era stato disattivato torna attivo col ruolo nuovo.
 */
export async function addUserToTenantTx(
  tx: TransactionClient,
  actor: PlatformActor,
  userId: string,
  tenant: { readonly id: string; readonly slug: string },
  role: PlatformMemberRole,
): Promise<PlatformMembershipResult> {
  const existing = await tx.membership.findUnique({
    where: { tenantId_userId: { tenantId: tenant.id, userId } },
  });
  if (existing?.status === 'ACTIVE') {
    return { tenantSlug: tenant.slug, role: existing.role, added: false };
  }
  const saved = existing
    ? await tx.membership.update({
        where: { id: existing.id },
        data: { role, status: 'ACTIVE', deactivatedAt: null },
      })
    : await tx.membership.create({
        data: { tenantId: tenant.id, userId, role, invitedById: actor.userId },
      });
  await recordPlatformAuditTx(tx, actor, {
    tenantId: tenant.id,
    action: AUDIT_ACTIONS.memberAddedByPlatform,
    entityType: 'Membership',
    entityId: saved.id,
    metadata: { role },
  });
  return { tenantSlug: tenant.slug, role, added: true };
}

export async function confirmUserAccess(input: ConfirmUserInput): Promise<ConfirmUserResult> {
  const email = normalizeEmail(input.email);
  if (!email) throw new ValidationError({ email: 'required' });
  const tenantSlug = input.tenantSlug?.trim().toLowerCase() || null;
  const role = input.role?.trim().toUpperCase() || null;
  if (tenantSlug && !isPlatformMemberRole(role)) {
    throw new ValidationError({ role: 'invalid_option' });
  }

  const result = await withSystemContext(
    getDb(),
    { reason: 'platform: accesso confermato a mano (senza email di conferma)' },
    async (tx) => {
      const actor = cliActor(await operatorByEmailTx(tx, input.operatorEmail));
      // Prima si registra da sola (sceglie lei la password): qui non si crea nessun account.
      // La stessa email e solo quella (un ILIKE prenderebbe «_» e «%» per qualunque carattere).
      const userId = await userIdWithEmailTx(tx, email);
      const user = userId
        ? await tx.user.findUnique({ where: { id: userId }, select: { id: true, status: true } })
        : null;
      if (!user || user.status !== 'ACTIVE') throw new NotFoundError('User');
      // La fioreria si controlla prima di cambiare qualcosa: un indirizzo sbagliato non conferma.
      const tenant = tenantSlug
        ? await tx.tenant.findUnique({
            where: { slug: tenantSlug },
            select: { id: true, slug: true, status: true },
          })
        : null;
      if (tenantSlug && (!tenant || tenant.status !== 'ACTIVE')) throw new NotFoundError('Tenant');

      const emailConfirmed = await confirmUserEmailTx(tx, actor, user.id);
      const membership =
        tenant && isPlatformMemberRole(role)
          ? await addUserToTenantTx(tx, actor, user.id, tenant, role)
          : null;
      return { userId: user.id, emailConfirmed, membership };
    },
  );
  logUserAccessConfirmed(result);
  return result;
}

/** Il log di un accesso confermato o di una persona aggiunta (CLI e pannello): solo ID. */
export function logUserAccessConfirmed(result: ConfirmUserResult): void {
  logger.warn(
    {
      userId: result.userId,
      emailConfirmed: result.emailConfirmed,
      memberAdded: result.membership?.added ?? false,
    },
    'accesso confermato a mano dalla piattaforma',
  );
}

export interface ResetTwoFactorInput {
  readonly operatorEmail: string;
  /** Email della persona che ha perso il telefono e i codici di respaldo. */
  readonly email: string;
}

export interface ResetTwoFactorResult {
  readonly userId: string;
  /** false = la persona non aveva la verifica attiva (nessun cambio). */
  readonly wasEnabled: boolean;
  /** Sessioni chiuse: la persona deve entrare di nuovo ovunque. */
  readonly sessionsClosed: number;
}

/**
 * Toglie la verifica in due passaggi e chiude tutte le sessioni della persona. Nessun controllo su
 * chi è la persona: dalla CLI l'amministratore che ha perso il telefono la toglie anche a sé stesso
 * (ADR-099, PROPOSTO 1); il pannello rifiuta sé stessi e gli altri amministratori prima di chiamarla.
 */
export async function resetUserTwoFactorTx(
  tx: TransactionClient,
  actor: PlatformActor,
  userId: string,
): Promise<ResetTwoFactorResult> {
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: { id: true, twoFactorEnabled: true },
  });
  if (!user) throw new NotFoundError('User');
  await tx.twoFactor.deleteMany({ where: { userId: user.id } });
  if (user.twoFactorEnabled) {
    await tx.user.update({ where: { id: user.id }, data: { twoFactorEnabled: false } });
  }
  const sessions = await tx.session.deleteMany({ where: { userId: user.id } });
  await recordPlatformAuditTx(tx, actor, {
    tenantId: null,
    action: AUDIT_ACTIONS.platformTwoFactorReset,
    entityType: 'User',
    entityId: user.id,
    metadata: { wasEnabled: user.twoFactorEnabled, sessions: sessions.count },
  });
  return { userId: user.id, wasEnabled: user.twoFactorEnabled, sessionsClosed: sessions.count };
}

/**
 * Supporto (ADR-077): chi ha perso telefono e codici di respaldo non entra più con la password.
 * L'amministratore, dopo aver verificato chi è (fuori dall'app), toglie la verifica e chiude tutte le
 * sue sessioni; al prossimo accesso basta la password e, se è titolare oltre la scadenza, la
 * riattiva subito. CLI di piattaforma (ADR-021), con audit.
 */
export async function resetUserTwoFactor(
  input: ResetTwoFactorInput,
): Promise<ResetTwoFactorResult> {
  const email = normalizeEmail(input.email);
  if (!email) throw new ValidationError({ email: 'required' });

  const result = await withSystemContext(
    getDb(),
    { reason: 'platform: verifica in due passaggi tolta (supporto)' },
    async (tx) => {
      const actor = cliActor(await operatorByEmailTx(tx, input.operatorEmail));
      const userId = await userIdWithEmailTx(tx, email);
      if (!userId) throw new NotFoundError('User');
      return resetUserTwoFactorTx(tx, actor, userId);
    },
  );
  logTwoFactorReset(result);
  return result;
}

/** Il log di una verifica in due passaggi tolta (CLI e pannello): solo ID e numeri. */
export function logTwoFactorReset(result: ResetTwoFactorResult): void {
  logger.warn(
    { userId: result.userId, wasEnabled: result.wasEnabled, sessions: result.sessionsClosed },
    'verifica in due passaggi tolta dalla piattaforma',
  );
}

// -----------------------------------------------------------------------------
// Sospendere e riattivare una persona (ADR-099)
// -----------------------------------------------------------------------------

export type PlatformStatusAction = 'suspend' | 'reactivate';

/** Il cambio di stato già validato: il motivo è obbligatorio solo per sospendere. */
export interface PlatformStatusChange {
  readonly next: 'SUSPENDED' | 'ACTIVE';
  readonly note: string | null;
}

/** «Sospendi» vuole il motivo (solo per il registro), «Riattiva» una nota facoltativa. */
export function parsePlatformStatusChange(
  action: PlatformStatusAction,
  raw: unknown,
): PlatformStatusChange {
  if (action === 'suspend') {
    const parsed = platformSuspensionSchema.safeParse(raw ?? {});
    if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
    return { next: 'SUSPENDED', note: parsed.data.note };
  }
  const parsed = platformReactivationSchema.safeParse(raw ?? {});
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  return { next: 'ACTIVE', note: parsed.data.note };
}

export interface UserStatusResult {
  readonly userId: string;
  readonly status: 'ACTIVE' | 'SUSPENDED';
  /** Sessioni chiuse con la sospensione (0 alla riattivazione). */
  readonly sessionsClosed: number;
}

/**
 * Sospende o riattiva una persona: mai sé stessi né un altro amministratore, solo da attiva a
 * sospesa e da sospesa ad attiva. Sospesa, le sue sessioni si chiudono (e l'accesso non ne apre di
 * nuove); nessuna email. Nel registro solo ID e il motivo.
 */
export async function setUserStatusTx(
  tx: TransactionClient,
  actor: PlatformActor,
  userId: string,
  change: PlatformStatusChange,
): Promise<UserStatusResult> {
  const rows = await tx.$queryRaw<{ id: string; status: string; platformRole: string }[]>`
    SELECT id, status::text AS status, "platformRole"::text AS "platformRole"
    FROM "User" WHERE id = ${userId}::uuid FOR UPDATE`;
  const user = rows[0];
  if (!user) throw new NotFoundError('User');
  const blocker = platformPersonBlocker({
    actorUserId: actor.userId,
    targetUserId: user.id,
    targetIsPlatformAdmin: user.platformRole !== 'NONE',
  });
  if (blocker) throw new ConflictError(blocker);
  if (change.next === 'SUSPENDED' && user.status !== 'ACTIVE') {
    throw new ConflictError('platform_person_not_active');
  }
  if (change.next === 'ACTIVE' && user.status !== 'SUSPENDED') {
    throw new ConflictError('platform_person_not_suspended');
  }
  await tx.user.update({ where: { id: user.id }, data: { status: change.next } });
  const sessionsClosed =
    change.next === 'SUSPENDED'
      ? (await tx.session.deleteMany({ where: { userId: user.id } })).count
      : 0;
  await recordPlatformAuditTx(tx, actor, {
    tenantId: null,
    action:
      change.next === 'SUSPENDED'
        ? AUDIT_ACTIONS.platformUserSuspended
        : AUDIT_ACTIONS.platformUserReactivated,
    entityType: 'User',
    entityId: user.id,
    metadata: { note: change.note, sessions: sessionsClosed },
  });
  return { userId: user.id, status: change.next, sessionsClosed };
}

/** CLI: `platform:person-status --action suspend|reactivate`. */
export async function changeUserStatus(input: {
  readonly operatorEmail: string;
  readonly email: string;
  readonly action: PlatformStatusAction;
  readonly note?: string | null;
}): Promise<UserStatusResult> {
  const email = normalizeEmail(input.email);
  if (!email) throw new ValidationError({ email: 'required' });
  const change = parsePlatformStatusChange(input.action, { note: input.note ?? '' });
  const result = await withSystemContext(
    getDb(),
    { reason: `platform: persona ${input.action === 'suspend' ? 'sospesa' : 'riattivata'}` },
    async (tx) => {
      const actor = cliActor(await operatorByEmailTx(tx, input.operatorEmail));
      const userId = await userIdWithEmailTx(tx, email);
      if (!userId) throw new NotFoundError('User');
      return setUserStatusTx(tx, actor, userId, change);
    },
  );
  logUserStatusChanged(result);
  return result;
}

/** Il log di una persona sospesa o riattivata (CLI e pannello): solo ID e numeri. */
export function logUserStatusChanged(result: UserStatusResult): void {
  logger.warn(
    { userId: result.userId, status: result.status, sessions: result.sessionsClosed },
    'stato della persona cambiato dalla piattaforma',
  );
}
