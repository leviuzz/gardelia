/**
 * Il codice dell'app di autenticazione a ogni modifica del pannello (ADR-099). Il controllo del
 * codice lo fa il web (Better Auth); qui il contatore dei codici sbagliati: righe del registro senza
 * fioreria (`security.platform_step_up_failed`), 5 in 15 minuti bloccano le modifiche per 15 minuti
 * (`stepUpLockedUntil`, PROPOSTO). Durante il blocco il codice non si controlla.
 *
 * Un tentativo alla volta per amministratore (`checkPlatformStepUp`): blocco, controllo del codice e
 * registro dell'errore stanno sotto lo stesso lock, così con richieste in parallelo nessuno prova più
 * di 5 codici prima del blocco (il sesto aspetta il quinto e trova le modifiche bloccate).
 */
import { getDb, withSystemContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  platformStepUpCode,
  stepUpLockedUntil,
  stepUpLookbackStart,
} from '@floral/domain';
import { logger } from '../logger';
import { assertPlatformContext, type PlatformContext } from './context';

/**
 * L'esito di un codice: giusto; dal formato sbagliato (non conta: un errore di battitura);
 * sbagliato (contato); o modifiche bloccate fino a `until` (il codice non si guarda nemmeno).
 */
export type PlatformStepUpResult =
  | { readonly kind: 'ok' }
  | { readonly kind: 'malformed' }
  | { readonly kind: 'wrong' }
  | { readonly kind: 'locked'; readonly until: Date };

async function lockedUntilTx(
  tx: TransactionClient,
  pctx: PlatformContext,
  now: Date,
): Promise<Date | null> {
  const failures = await tx.auditLog.findMany({
    where: {
      tenantId: null,
      actorUserId: pctx.userId,
      action: AUDIT_ACTIONS.securityPlatformStepUpFailed,
      createdAt: { gte: stepUpLookbackStart(now) },
    },
    select: { createdAt: true },
  });
  return stepUpLockedUntil(
    failures.map((row) => row.createdAt),
    now,
  );
}

/**
 * L'ora del database adesso (`clock_timestamp()`, non `now()`: quella è l'inizio della transazione,
 * prima dell'attesa del lock). Una sola ora per il blocco e per gli errori: `checkPlatformStepUp`
 * scrive l'errore con questa (`createdAt`), perché Prisma da solo metterebbe l'ora del server
 * dell'app, e la regola ignora gli errori «nel futuro». Con due orologi, o con l'ora letta prima di
 * mettersi in coda, un tentativo in attesa non vedrebbe gli errori scritti mentre aspettava.
 */
async function databaseNowTx(tx: TransactionClient): Promise<Date> {
  const rows = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  return rows[0]?.now ?? new Date();
}

/**
 * Fino a quando le modifiche sono bloccate per i codici sbagliati; null se non lo sono. `now` solo
 * per i test (un istante diverso da adesso); di norma l'ora del database.
 */
export async function platformStepUpLockedUntil(
  pctx: PlatformContext,
  now?: Date,
): Promise<Date | null> {
  assertPlatformContext(pctx);
  return withSystemContext(
    getDb(),
    { reason: 'platform: codici sbagliati del pannello' },
    async (tx) => lockedUntilTx(tx, pctx, now ?? (await databaseNowTx(tx))),
  );
}

/**
 * Il codice di una modifica, nell'ordine del pannello: se le modifiche sono bloccate non si guarda;
 * un formato sbagliato (non 6 cifre) non conta; se `verify` dice che è sbagliato si conta (evento di
 * sicurezza, solo ID: mai il codice). `verify` è il controllo di Better Auth, chiamato con il codice
 * già pulito sotto il lock dell'amministratore (tiene una connessione mentre aspetta).
 */
export async function checkPlatformStepUp(
  pctx: PlatformContext,
  rawCode: unknown,
  verify: (code: string) => Promise<boolean>,
  /** Solo per i test (un istante diverso da adesso); di norma l'ora del database, dopo il lock. */
  now?: Date,
): Promise<PlatformStepUpResult> {
  assertPlatformContext(pctx);
  return withSystemContext(
    getDb(),
    { reason: 'platform: codice del pannello' },
    async (tx): Promise<PlatformStepUpResult> => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('floral:platform-step-up'), hashtext(${pctx.userId}))`;
      // L'ora del database dopo il lock: per il blocco e per l'errore che si scrive.
      const at = now ?? (await databaseNowTx(tx));
      const until = await lockedUntilTx(tx, pctx, at);
      if (until) return { kind: 'locked', until };
      const code = platformStepUpCode(rawCode);
      if (!code) return { kind: 'malformed' };
      if (await verify(code)) return { kind: 'ok' };
      // Nella transazione del lock: chi aspetta lo trova già scritto.
      await tx.auditLog.create({
        data: {
          tenantId: null,
          actorUserId: pctx.userId,
          action: AUDIT_ACTIONS.securityPlatformStepUpFailed,
          entityType: 'User',
          entityId: pctx.userId,
          requestId: pctx.requestId,
          ipAddress: pctx.ip,
          createdAt: at,
        },
      });
      logger.warn(
        {
          action: AUDIT_ACTIONS.securityPlatformStepUpFailed,
          actorUserId: pctx.userId,
          requestId: pctx.requestId,
        },
        'evento di sicurezza',
      );
      return { kind: 'wrong' };
    },
  );
}
