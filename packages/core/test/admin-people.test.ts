import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb } from '@floral/db';
import { createTestUser, type TestUser } from '@floral/db/testing';
import { AUDIT_ACTIONS } from '@floral/domain';
import {
  addPlatformPersonToShop,
  confirmPlatformPersonEmail,
  findPlatformPersonByEmail,
  getPlatformPerson,
  reactivatePlatformPerson,
  resetPlatformPersonTwoFactor,
  suspendPlatformPerson,
  type PlatformContext,
} from '../src/admin';
import { NotFoundError, ValidationError, resolveTenantContext } from '../src/index';
import { changeUserStatus, resetUserTwoFactor } from '../src/platform';
import { createTestShop, type TestShop } from '../src/testing';
import { auditRows, createPanelAdmin, panelContext } from './support/platform';

/**
 * Pannello della piattaforma (ADR-099), le persone: «Cerca per email» (senza badare alle maiuscole,
 * mai un ILIKE), la scheda (registrata una volta ogni 10 minuti), «Conferma l'email», «Aggiungi a una
 * fioreria», «Azzera la verifica in due passaggi», «Sospendi» (le sessioni si chiudono) e
 * «Riattiva». Mai su sé stessi né su un altro amministratore.
 */

const db = getDb();
const MINUTE = 60_000;
let admin: TestUser;
let ctx: PlatformContext;
let shop: TestShop;

async function sessionFor(userId: string, tag: string): Promise<void> {
  await db.session.create({
    data: {
      userId,
      token: `panel-${userId}-${tag}`,
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
}

async function unverifiedPerson(name: string): Promise<TestUser> {
  const user = await createTestUser(db, { name });
  await db.user.update({ where: { id: user.id }, data: { emailVerified: false } });
  return user;
}

beforeAll(async () => {
  admin = await createPanelAdmin('Admin Personas');
  ctx = await panelContext(admin, { requestId: 'r-people', ip: '203.0.113.8' });
  shop = await createTestShop('Florería Personas');
});

afterAll(async () => {
  await disconnectDb();
});

describe('«Cerca per email»', () => {
  it('senza badare alle maiuscole; un «_» non vale qualunque carattere; un’email non valida è un errore', async () => {
    const tag = Math.random().toString(36).slice(2, 10);
    const maria = await createTestUser(db, {
      name: 'María Busca',
      email: `mar1a-${tag}@example.com`,
    });
    expect(await findPlatformPersonByEmail(ctx, ` MAR1A-${tag}@EXAMPLE.COM `)).toBe(maria.id);
    expect(await findPlatformPersonByEmail(ctx, `mar_a-${tag}@example.com`)).toBeNull();
    expect(await findPlatformPersonByEmail(ctx, `nadie-${tag}@example.com`)).toBeNull();
    await expect(findPlatformPersonByEmail(ctx, 'no es un email')).rejects.toMatchObject({
      fieldErrors: { email: 'invalid_email' },
    });
  });
});

describe('la scheda di una persona', () => {
  it('email, verifiche, stato, ultima attività e fiorerie; aprirla va nel registro ogni 10 minuti', async () => {
    const person = shop.managerUser;
    await sessionFor(person.id, 'detail');
    const detail = await getPlatformPerson(ctx, person.id);
    expect(detail).toMatchObject({
      id: person.id,
      email: person.email,
      emailVerified: true,
      twoFactorEnabled: false,
      hasPassword: false,
      status: 'ACTIVE',
      platformRole: 'NONE',
      lastActiveAt: expect.any(Date),
      blocker: null,
      memberships: [
        {
          tenantId: shop.tenant.tenantId,
          tenantSlug: shop.tenant.slug,
          tenantName: 'Florería Personas',
          tenantStatus: 'ACTIVE',
          role: 'MANAGER',
          status: 'ACTIVE',
        },
      ],
    });
    await getPlatformPerson(ctx, person.id);
    const viewed = () =>
      auditRows({
        tenantId: null,
        entityId: person.id,
        action: AUDIT_ACTIONS.platformPersonViewed,
      });
    expect(await viewed()).toHaveLength(1);
    expect((await viewed())[0]).toMatchObject({
      actorUserId: admin.id,
      entityType: 'User',
      requestId: 'r-people',
      metadata: { via: 'platform-panel' },
    });
    await getPlatformPerson(ctx, person.id, new Date(Date.now() + 11 * MINUTE));
    expect(await viewed()).toHaveLength(2);

    // Sé stessi e un altro amministratore: la scheda lo dice (le azioni non si mostrano).
    expect((await getPlatformPerson(ctx, admin.id)).blocker).toBe('platform_person_self');
    const otherAdmin = await createPanelAdmin('Otro Admin');
    expect((await getPlatformPerson(ctx, otherAdmin.id)).blocker).toBe('platform_person_admin');

    await expect(getPlatformPerson(ctx, crypto.randomUUID())).rejects.toBeInstanceOf(NotFoundError);
    await expect(getPlatformPerson(ctx, 'no-es-un-id')).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('le azioni sulla persona', () => {
  it('«Conferma l’email»: una volta sola, nel registro senza fioreria', async () => {
    const person = await unverifiedPerson('Persona Sin Confirmar');
    expect(await confirmPlatformPersonEmail(ctx, person.id)).toEqual({
      userId: person.id,
      emailConfirmed: true,
    });
    expect(await confirmPlatformPersonEmail(ctx, person.id)).toEqual({
      userId: person.id,
      emailConfirmed: false,
    });
    const rows = await auditRows({ entityId: person.id });
    expect(rows.map((row) => [row.action, row.tenantId])).toEqual([
      [AUDIT_ACTIONS.platformUserEmailConfirmed, null],
    ]);
    expect(rows[0]).toMatchObject({
      actorUserId: admin.id,
      requestId: 'r-people',
      ipAddress: '203.0.113.8',
      metadata: { via: 'platform-panel' },
    });
    await expect(confirmPlatformPersonEmail(ctx, crypto.randomUUID())).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('«Aggiungi a una fioreria»: gerente o staff, mai titolare; un indirizzo sbagliato è un errore del campo', async () => {
    const person = await createTestUser(db, { name: 'Persona Nueva' });
    await expect(
      addPlatformPersonToShop(ctx, person.id, { tenantSlug: shop.tenant.slug, role: 'OWNER' }),
    ).rejects.toMatchObject({ fieldErrors: { role: 'invalid_option' } });
    await expect(
      addPlatformPersonToShop(ctx, person.id, { tenantSlug: 'no-existe-floreria', role: 'STAFF' }),
    ).rejects.toMatchObject({ fieldErrors: { tenantSlug: 'invalid' } });
    expect(
      await addPlatformPersonToShop(ctx, person.id, {
        tenantSlug: ` ${shop.tenant.slug.toUpperCase()} `,
        role: 'STAFF',
      }),
    ).toEqual({ tenantSlug: shop.tenant.slug, role: 'STAFF', added: true });
    expect((await resolveTenantContext({ userId: person.id, slug: shop.tenant.slug }))?.role).toBe(
      'STAFF',
    );
    expect(
      await addPlatformPersonToShop(ctx, person.id, {
        tenantSlug: shop.tenant.slug,
        role: 'MANAGER',
      }),
    ).toEqual({ tenantSlug: shop.tenant.slug, role: 'STAFF', added: false });
    const added = await auditRows({
      tenantId: shop.tenant.tenantId,
      action: AUDIT_ACTIONS.memberAddedByPlatform,
      actorUserId: admin.id,
    });
    expect(added).toHaveLength(1);
    expect(added[0]?.metadata).toMatchObject({ via: 'platform-panel', role: 'STAFF' });
  });

  it('«Azzera la verifica in due passaggi»: solo con «Ho verificato chi è»; chiude le sessioni', async () => {
    const person = await createTestUser(db, { name: 'Persona Sin Teléfono' });
    await db.user.update({ where: { id: person.id }, data: { twoFactorEnabled: true } });
    await db.twoFactor.create({
      data: { userId: person.id, secret: 'cifrato', backupCodes: 'cifrati', verified: true },
    });
    await sessionFor(person.id, 'a');
    await sessionFor(person.id, 'b');
    await expect(resetPlatformPersonTwoFactor(ctx, person.id, {})).rejects.toMatchObject({
      fieldErrors: { identityChecked: 'consent_required' },
    });
    expect(await db.user.findUniqueOrThrow({ where: { id: person.id } })).toMatchObject({
      twoFactorEnabled: true,
    });
    expect(await resetPlatformPersonTwoFactor(ctx, person.id, { identityChecked: 'on' })).toEqual({
      userId: person.id,
      wasEnabled: true,
      sessionsClosed: 2,
    });
    expect(await db.twoFactor.count({ where: { userId: person.id } })).toBe(0);
    expect(await db.session.count({ where: { userId: person.id } })).toBe(0);
    const rows = await auditRows({
      entityId: person.id,
      action: AUDIT_ACTIONS.platformTwoFactorReset,
    });
    expect(rows[0]?.metadata).toMatchObject({
      via: 'platform-panel',
      wasEnabled: true,
      sessions: 2,
    });
  });

  it('«Sospendi» chiude le sessioni e toglie l’accesso; «Riattiva» lo ridà; gli stati si controllano', async () => {
    const person = await createTestUser(db, { name: 'Persona Suspendida' });
    const ownedShop = await createTestShop('Florería de la Suspendida');
    await sessionFor(person.id, 'one');
    await expect(suspendPlatformPerson(ctx, person.id, { note: '' })).rejects.toMatchObject({
      fieldErrors: { note: 'required' },
    });
    expect(await suspendPlatformPerson(ctx, person.id, { note: 'Fraude con tarjetas' })).toEqual({
      userId: person.id,
      status: 'SUSPENDED',
      sessionsClosed: 1,
    });
    expect(await db.session.count({ where: { userId: person.id } })).toBe(0);
    expect((await db.user.findUniqueOrThrow({ where: { id: person.id } })).status).toBe(
      'SUSPENDED',
    );
    await expect(suspendPlatformPerson(ctx, person.id, { note: 'Otra vez' })).rejects.toMatchObject(
      { reason: 'platform_person_not_active' },
    );

    // Un titolare sospeso non entra nella sua fioreria.
    const owner = ownedShop.tenant.owner;
    await suspendPlatformPerson(ctx, owner.id, { note: 'Suplantación' });
    expect(
      await resolveTenantContext({ userId: owner.id, slug: ownedShop.tenant.slug }),
    ).toBeNull();

    expect(await reactivatePlatformPerson(ctx, person.id, {})).toEqual({
      userId: person.id,
      status: 'ACTIVE',
      sessionsClosed: 0,
    });
    await expect(reactivatePlatformPerson(ctx, person.id, {})).rejects.toMatchObject({
      reason: 'platform_person_not_suspended',
    });
    await reactivatePlatformPerson(ctx, owner.id, { note: 'Era él' });
    expect(
      await resolveTenantContext({ userId: owner.id, slug: ownedShop.tenant.slug }),
    ).not.toBeNull();

    const rows = await auditRows({ entityId: person.id, tenantId: null });
    expect(rows.map((row) => row.action)).toEqual([
      AUDIT_ACTIONS.platformUserSuspended,
      AUDIT_ACTIONS.platformUserReactivated,
    ]);
    expect(rows[0]).toMatchObject({
      actorUserId: admin.id,
      metadata: { via: 'platform-panel', note: 'Fraude con tarjetas', sessions: 1 },
    });
    expect(rows[1]?.metadata).toMatchObject({ via: 'platform-panel', note: null, sessions: 0 });
  });

  it('mai su sé stessi né su un altro amministratore (anche dalla CLI)', async () => {
    const otherAdmin = await createPanelAdmin('Admin Intocable');
    await sessionFor(otherAdmin.id, 'keep');
    for (const [target, reason] of [
      [admin.id, 'platform_person_self'],
      [otherAdmin.id, 'platform_person_admin'],
    ] as const) {
      await expect(suspendPlatformPerson(ctx, target, { note: 'No' })).rejects.toMatchObject({
        reason,
      });
      await expect(reactivatePlatformPerson(ctx, target, {})).rejects.toMatchObject({ reason });
      await expect(
        resetPlatformPersonTwoFactor(ctx, target, { identityChecked: 'on' }),
      ).rejects.toMatchObject({ reason });
    }
    await expect(
      changeUserStatus({
        operatorEmail: admin.email,
        email: otherAdmin.email,
        action: 'suspend',
        note: 'No',
      }),
    ).rejects.toMatchObject({ reason: 'platform_person_admin' });
    expect(await db.session.count({ where: { userId: otherAdmin.id } })).toBe(1);
    expect((await db.user.findUniqueOrThrow({ where: { id: otherAdmin.id } })).status).toBe(
      'ACTIVE',
    );
    // Dalla CLI l'amministratore senza telefono si toglie la verifica da solo (la riserva).
    await db.user.update({ where: { id: otherAdmin.id }, data: { twoFactorEnabled: true } });
    expect(
      await resetUserTwoFactor({ operatorEmail: otherAdmin.email, email: otherAdmin.email }),
    ).toMatchObject({ userId: otherAdmin.id, wasEnabled: true });
  });

  it('dalla CLI: sospendere vuole il motivo, nel registro con `via: platform-cli`', async () => {
    const person = await createTestUser(db, { name: 'Persona CLI' });
    await expect(
      changeUserStatus({ operatorEmail: admin.email, email: person.email, action: 'suspend' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      changeUserStatus({
        operatorEmail: person.email,
        email: person.email,
        action: 'suspend',
        note: 'x',
      }),
    ).rejects.toMatchObject({ reason: 'platform_admin_required' });
    expect(
      await changeUserStatus({
        operatorEmail: admin.email.toUpperCase(),
        email: person.email.toUpperCase(),
        action: 'suspend',
        note: 'Spam',
      }),
    ).toMatchObject({ status: 'SUSPENDED' });
    expect(
      await changeUserStatus({
        operatorEmail: admin.email,
        email: person.email,
        action: 'reactivate',
      }),
    ).toMatchObject({ status: 'ACTIVE' });
    const rows = await auditRows({ entityId: person.id, tenantId: null });
    expect(rows.map((row) => row.metadata)).toEqual([
      { via: 'platform-cli', note: 'Spam', sessions: 0 },
      { via: 'platform-cli', note: null, sessions: 0 },
    ]);
  });
});
