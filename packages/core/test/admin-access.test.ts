import { afterAll, describe, expect, it, vi } from 'vitest';
import { disconnectDb, getDb } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import { AUDIT_ACTIONS, PLATFORM_STEP_UP } from '@floral/domain';
import {
  addPlatformPersonToShop,
  changePlatformShopPlan,
  checkPlatformStepUp,
  confirmPlatformPersonEmail,
  findPlatformPersonByEmail,
  getPlatformOverview,
  getPlatformPerson,
  getPlatformShop,
  getPlatformSwitchesForPanel,
  grantPlatformShopCredits,
  listPlatformLog,
  listPlatformReviews,
  listPlatformShops,
  moderatePlatformReview,
  platformStepUpLockedUntil,
  reactivatePlatformPerson,
  reactivatePlatformShop,
  resetPlatformPersonTwoFactor,
  resolvePlatformAccess,
  sendPlatformTestError,
  setPlatformSwitch,
  suspendPlatformPerson,
  suspendPlatformShop,
  type PlatformContext,
} from '../src/admin';
import { ForbiddenError, MemoryMailer, getTenantPlan, isPlatformAdmin } from '../src/index';
import { createTestShop } from '../src/testing';
import { auditRows, createPanelAdmin, panelContext } from './support/platform';

/**
 * Pannello della piattaforma (ADR-099): chi entra. Solo l'amministratore della piattaforma con la
 * verifica in due passaggi; chiunque altro è un 404 con l'evento di sicurezza. Un contesto nasce solo
 * da `resolvePlatformAccess`: ogni servizio rifiuta un oggetto con la stessa forma costruito altrove.
 * Il contatore dei codici sbagliati blocca le modifiche dopo 5 errori in 15 minuti.
 */

const db = getDb();

afterAll(async () => {
  await disconnectDb();
});

describe('chi entra nel pannello', () => {
  it('chi non è amministratore: negato, con l’evento di sicurezza (solo il suo id)', async () => {
    const shop = await createTestShop('Florería No Admin');
    const owner = shop.tenant.owner;
    expect(
      await resolvePlatformAccess({ userId: owner.id, requestId: 'r-1', ip: '198.51.100.9' }),
    ).toEqual({ kind: 'denied' });
    const events = await auditRows({
      tenantId: null,
      actorUserId: owner.id,
      action: AUDIT_ACTIONS.securityPlatformAccessDenied,
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      entityType: 'User',
      entityId: owner.id,
      requestId: 'r-1',
      ipAddress: '198.51.100.9',
    });
    // Un id che non è un UUID: negato senza scrivere nulla.
    expect(await resolvePlatformAccess({ userId: 'no-es-un-id' })).toEqual({ kind: 'denied' });
  });

  it('un amministratore sospeso o con l’email non confermata: negato', async () => {
    const suspended = await createPanelAdmin('Admin Suspendido');
    await db.user.update({ where: { id: suspended.id }, data: { status: 'SUSPENDED' } });
    expect(await resolvePlatformAccess({ userId: suspended.id })).toEqual({ kind: 'denied' });

    const unverified = await createPanelAdmin('Admin Sin Confirmar');
    await db.user.update({ where: { id: unverified.id }, data: { emailVerified: false } });
    expect(await resolvePlatformAccess({ userId: unverified.id })).toEqual({ kind: 'denied' });
  });

  it('senza la verifica in due passaggi: la pagina che la spiega (con o senza password)', async () => {
    const admin = await createPanelAdmin('Admin Sin 2FA');
    await db.user.update({ where: { id: admin.id }, data: { twoFactorEnabled: false } });
    // Solo Google: prima serve una password.
    expect(await resolvePlatformAccess({ userId: admin.id })).toEqual({
      kind: 'needs_two_factor',
      hasPassword: false,
    });
    await db.account.create({
      data: { userId: admin.id, accountId: admin.id, providerId: 'credential', password: 'hash' },
    });
    expect(await resolvePlatformAccess({ userId: admin.id })).toEqual({
      kind: 'needs_two_factor',
      hasPassword: true,
    });
    // Non è un tentativo: nessun evento di sicurezza.
    expect(
      await auditRows({
        actorUserId: admin.id,
        action: AUDIT_ACTIONS.securityPlatformAccessDenied,
      }),
    ).toEqual([]);
  });

  it('l’amministratore con la verifica: il contesto, congelato', async () => {
    const admin = await createPanelAdmin('Admin Completo');
    const access = await resolvePlatformAccess({ userId: admin.id, requestId: 'r-2', ip: '::1' });
    expect(access.kind).toBe('admin');
    if (access.kind !== 'admin') return;
    expect(access.ctx).toMatchObject({ userId: admin.id, requestId: 'r-2', ip: '::1' });
    expect(Object.isFrozen(access.ctx)).toBe(true);
    expect((await getPlatformOverview(access.ctx)).shops.total).toBeGreaterThan(0);
  });
});

describe('un contesto costruito altrove', () => {
  it('ogni servizio del pannello lo rifiuta, prima di leggere o scrivere qualcosa', async () => {
    const admin = await createPanelAdmin('Admin Copiado');
    const real = await panelContext(admin);
    // Stessa forma, stesso utente: non nato da `resolvePlatformAccess`.
    const forged: PlatformContext = { ...real };
    const shop = await createTestShop('Florería Contexto Falso');
    const tenantId = shop.tenant.tenantId;
    const person = shop.staffUser.id;
    const mail = {
      mailer: new MemoryMailer(),
      appUrl: 'http://localhost:3000/app',
      contactUrl: null,
    };
    const calls: [string, () => Promise<unknown>][] = [
      ['platformStepUpLockedUntil', () => platformStepUpLockedUntil(forged)],
      ['checkPlatformStepUp', () => checkPlatformStepUp(forged, '123456', async () => true)],
      ['getPlatformOverview', () => getPlatformOverview(forged)],
      [
        'listPlatformShops',
        () => listPlatformShops(forged, { q: '', status: null, mode: null, page: 1 }),
      ],
      ['getPlatformShop', () => getPlatformShop(forged, tenantId)],
      [
        'changePlatformShopPlan',
        () =>
          changePlatformShopPlan(forged, tenantId, { planCode: 'PROFESSIONAL', status: 'PILOT' }),
      ],
      [
        'grantPlatformShopCredits',
        () =>
          grantPlatformShopCredits(forged, tenantId, { feature: 'BOUQUET_PREVIEW', units: '5' }),
      ],
      ['suspendPlatformShop', () => suspendPlatformShop(forged, tenantId, { note: 'Abuso' }, mail)],
      ['reactivatePlatformShop', () => reactivatePlatformShop(forged, tenantId, {}, mail)],
      ['findPlatformPersonByEmail', () => findPlatformPersonByEmail(forged, admin.email)],
      ['getPlatformPerson', () => getPlatformPerson(forged, person)],
      ['confirmPlatformPersonEmail', () => confirmPlatformPersonEmail(forged, person)],
      [
        'addPlatformPersonToShop',
        () =>
          addPlatformPersonToShop(forged, person, { tenantSlug: shop.tenant.slug, role: 'STAFF' }),
      ],
      [
        'resetPlatformPersonTwoFactor',
        () => resetPlatformPersonTwoFactor(forged, person, { identityChecked: 'on' }),
      ],
      ['suspendPlatformPerson', () => suspendPlatformPerson(forged, person, { note: 'Abuso' })],
      ['reactivatePlatformPerson', () => reactivatePlatformPerson(forged, person, {})],
      ['listPlatformReviews', () => listPlatformReviews(forged)],
      [
        'moderatePlatformReview',
        () => moderatePlatformReview(forged, crypto.randomUUID(), { decision: 'HIDE' }),
      ],
      ['listPlatformLog', () => listPlatformLog(forged, { kind: 'all', page: 1 })],
      ['getPlatformSwitchesForPanel', () => getPlatformSwitchesForPanel(forged)],
      // Un nome sconosciuto: anche senza il controllo non metterebbe in pausa niente.
      ['setPlatformSwitch', () => setPlatformSwitch(forged, { switchName: 'NOPE', paused: 'on' })],
      // Sincrono: dentro una funzione async il rifiuto si controlla come gli altri.
      ['sendPlatformTestError', async () => sendPlatformTestError(forged)],
    ];
    for (const [name, call] of calls) {
      await expect(call(), name).rejects.toBeInstanceOf(ForbiddenError);
    }
    // Nulla è cambiato, nulla è stato registrato a nome dell'amministratore.
    expect((await getTenantPlan(shop.owner)).subscription).toBeNull();
    expect(await auditRows({ actorUserId: admin.id })).toEqual([]);
    // Un valore che non è nemmeno un oggetto.
    await expect(getPlatformOverview(null as unknown as PlatformContext)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('un amministratore sospeso dopo aver aperto il pannello non modifica più', async () => {
    const admin = await createPanelAdmin('Admin Que Pierde El Rol');
    const ctx = await panelContext(admin);
    const shop = await createTestShop('Florería Rol Perdido');
    await db.user.update({ where: { id: admin.id }, data: { status: 'SUSPENDED' } });
    await expect(
      changePlatformShopPlan(ctx, shop.tenant.tenantId, {
        planCode: 'PROFESSIONAL',
        status: 'PILOT',
      }),
    ).rejects.toMatchObject({ reason: 'platform_admin_required' });
    expect((await getTenantPlan(shop.owner)).subscription).toBeNull();
  });
});

describe('il codice dell’app a ogni modifica', () => {
  it('5 codici sbagliati in 15 minuti bloccano le modifiche per 15 minuti', async () => {
    const admin = await createPanelAdmin('Admin Códigos');
    const ctx = await panelContext(admin, { requestId: 'r-step-up' });
    expect(await platformStepUpLockedUntil(ctx)).toBeNull();
    expect(await checkPlatformStepUp(ctx, '123456', async () => true)).toEqual({ kind: 'ok' });
    // Un formato sbagliato non arriva al controllo e non conta.
    const never = async () => {
      throw new Error('mai chiamato');
    };
    for (const raw of ['', '12345', 'abcdef', '1234567', null]) {
      expect(await checkPlatformStepUp(ctx, raw, never)).toEqual({ kind: 'malformed' });
    }
    // Gli spazi si ignorano, come li mostra l'app («246 810»).
    let received: string | null = null;
    await checkPlatformStepUp(ctx, '246 810', async (code) => {
      received = code;
      return true;
    });
    expect(received).toBe('246810');
    for (let i = 1; i < PLATFORM_STEP_UP.maxFailures; i += 1) {
      expect(await checkPlatformStepUp(ctx, '000000', async () => false)).toEqual({
        kind: 'wrong',
      });
    }
    expect(await platformStepUpLockedUntil(ctx)).toBeNull();
    expect(await checkPlatformStepUp(ctx, '000000', async () => false)).toEqual({ kind: 'wrong' });
    const until = await platformStepUpLockedUntil(ctx);
    expect(until).toBeInstanceOf(Date);
    const remaining = until!.getTime() - Date.now();
    expect(remaining).toBeGreaterThan(14 * 60_000);
    expect(remaining).toBeLessThanOrEqual(PLATFORM_STEP_UP.windowMinutes * 60_000);

    // Bloccate: il codice non si controlla nemmeno (anche se giusto) e non conta un errore in più.
    let checked = false;
    const verify = async () => {
      checked = true;
      return true;
    };
    expect(await checkPlatformStepUp(ctx, '123456', verify)).toEqual({ kind: 'locked', until });
    expect(checked).toBe(false);
    // Dopo 15 minuti il blocco finisce da solo.
    expect(await platformStepUpLockedUntil(ctx, new Date(until!.getTime() + 1))).toBeNull();
    expect(
      await checkPlatformStepUp(ctx, '123456', verify, new Date(until!.getTime() + 1)),
    ).toEqual({
      kind: 'ok',
    });

    const failures = await auditRows({
      tenantId: null,
      actorUserId: admin.id,
      action: AUDIT_ACTIONS.securityPlatformStepUpFailed,
    });
    expect(failures).toHaveLength(PLATFORM_STEP_UP.maxFailures);
    expect(failures[0]).toMatchObject({ entityId: admin.id, requestId: 'r-step-up' });
    expect(failures[0]?.metadata).toBeNull();

    // Un altro amministratore non è bloccato dagli errori del primo.
    const other = await panelContext(await createPanelAdmin('Admin Libre'));
    expect(await platformStepUpLockedUntil(other)).toBeNull();
  });

  it('con l’orologio del server dell’app avanti, il blocco vale lo stesso: una sola ora, quella del database', async () => {
    const admin = await createPanelAdmin('Admin Reloj');
    const ctx = await panelContext(admin);
    // Il processo dell'app un'ora avanti rispetto al database (Prisma mette da sé `createdAt` con
    // l'ora del processo): gli errori scritti non devono sembrare «nel futuro» al controllo.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.now() + 60 * 60_000));
    try {
      for (let i = 0; i < PLATFORM_STEP_UP.maxFailures; i += 1) {
        expect(await checkPlatformStepUp(ctx, '000000', async () => false)).toEqual({
          kind: 'wrong',
        });
      }
      let checked = false;
      const result = await checkPlatformStepUp(ctx, '123456', async () => {
        checked = true;
        return true;
      });
      expect(result.kind).toBe('locked');
      expect(checked).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('con tanti codici insieme se ne provano al massimo 5: gli altri trovano il blocco', async () => {
    const admin = await createPanelAdmin('Admin En Paralelo');
    const ctx = await panelContext(admin);
    let verified = 0;
    const wrong = async () => {
      verified += 1;
      // Un controllo che non è istantaneo, come quello di Better Auth.
      await new Promise((resolve) => setTimeout(resolve, 20));
      return false;
    };
    const attempts = 12;
    const results = await Promise.all(
      Array.from({ length: attempts }, () => checkPlatformStepUp(ctx, '000000', wrong)),
    );
    expect(verified).toBe(PLATFORM_STEP_UP.maxFailures);
    expect(results.filter((result) => result.kind === 'wrong')).toHaveLength(
      PLATFORM_STEP_UP.maxFailures,
    );
    expect(results.filter((result) => result.kind === 'locked')).toHaveLength(
      attempts - PLATFORM_STEP_UP.maxFailures,
    );
    const failures = await auditRows({
      tenantId: null,
      actorUserId: admin.id,
      action: AUDIT_ACTIONS.securityPlatformStepUpFailed,
    });
    expect(failures).toHaveLength(PLATFORM_STEP_UP.maxFailures);
  });
});

describe('la voce del menu', () => {
  it('isPlatformAdmin: solo l’amministratore attivo con l’email confermata (anche senza 2FA)', async () => {
    const admin = await createPanelAdmin('Admin Menú');
    const someone = await createTestUser(db, { name: 'Persona Menú' });
    expect(await isPlatformAdmin(admin.id)).toBe(true);
    expect(await isPlatformAdmin(someone.id)).toBe(false);
    expect(await isPlatformAdmin('no-es-un-id')).toBe(false);
    // Senza la verifica in due passaggi la voce resta: la pagina spiega come attivarla.
    await db.user.update({ where: { id: admin.id }, data: { twoFactorEnabled: false } });
    expect(await isPlatformAdmin(admin.id)).toBe(true);
    await db.user.update({ where: { id: admin.id }, data: { emailVerified: false } });
    expect(await isPlatformAdmin(admin.id)).toBe(false);
    await db.user.update({
      where: { id: admin.id },
      data: { emailVerified: true, status: 'SUSPENDED' },
    });
    expect(await isPlatformAdmin(admin.id)).toBe(false);
  });
});
