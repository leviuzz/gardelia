import 'server-only';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware, isAPIError } from 'better-auth/api';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { nextCookies } from 'better-auth/next-js';
import { twoFactor } from 'better-auth/plugins';
import {
  deleteAccountEmail,
  endBuyerSubscriptionsForDeletion,
  getBuyerAccountDeletionBlockers,
  getMailer,
  logger,
  passwordResetEmail,
  recordAccountSecurityEvent,
  recordBuyerAccountDeleted,
  verificationEmail,
} from '@floral/core';
import { getDb } from '@floral/db';
import { AUDIT_ACTIONS, BRAND, TWO_FACTOR_POLICY, newId } from '@floral/domain';
import { googleCredentials, serverEnv } from './env';
import { orderMailDeps } from './order-mail';
import { accountRoutes } from './routes';

/**
 * Autenticazione (identità) con Better Auth: email/password, verifica email obbligatoria,
 * reset password, sessioni su database, rate limiting condiviso su database, login con Google
 * facoltativo (ADR-036).
 *
 * L'AUTORIZZAZIONE (tenant, ruoli, permessi) NON è delegata alla libreria: vive in @floral/core.
 * Le tabelle di identità (User, Session, Account, Verification, RateLimit) non hanno RLS
 * perché la libreria vi accede prima che esista un contesto tenant.
 */
function createAuth() {
  const env = serverEnv();
  const baseURL = env.BETTER_AUTH_URL ?? env.APP_URL;
  const google = googleCredentials(env);

  return betterAuth({
    appName: BRAND.productName,
    baseURL,
    secret: env.BETTER_AUTH_SECRET,
    database: prismaAdapter(getDb(), { provider: 'postgresql' }),
    trustedOrigins: [env.APP_URL],
    telemetry: { enabled: false },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      sendResetPassword: async ({ user, url }) => {
        await getMailer().send(passwordResetEmail({ to: user.email, name: user.name, url }));
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: 60 * 60,
      sendVerificationEmail: async ({ user, url }) => {
        await getMailer().send(verificationEmail({ to: user.email, name: user.name, url }));
      },
    },
    // "Eliminar mi cuenta" di chi compra (diritto di cancellazione, ADR-068): si conferma con il link
    // dell'email (vale anche per chi entra con Google, senza password); subito prima di cancellare si
    // ricontrolla che la persona non faccia parte di una fioreria e non abbia ordini in corso.
    user: {
      deleteUser: {
        enabled: true,
        deleteTokenExpiresIn: 24 * 60 * 60,
        sendDeleteAccountVerification: async ({ user, token }) => {
          const blockers = await getBuyerAccountDeletionBlockers({ userId: user.id });
          if (blockers.length > 0) {
            // La pagina non offre il pulsante in questi casi: qui si arriva solo forzando.
            throw new APIError('BAD_REQUEST', {
              message: 'Account deletion not allowed',
              code: 'ACCOUNT_DELETION_BLOCKED',
            });
          }
          const url = `${env.APP_URL.replace(/\/+$/, '')}${accountRoutes.deleteConfirm(token)}`;
          await getMailer().send(deleteAccountEmail({ to: user.email, name: user.name, url }));
        },
        beforeDelete: async (user) => {
          const blockers = await getBuyerAccountDeletionBlockers({ userId: user.id });
          if (blockers.length > 0) {
            throw new APIError('BAD_REQUEST', {
              message: 'Account deletion not allowed',
              code: 'ACCOUNT_DELETION_BLOCKED',
            });
          }
          // M7-1: gli abbonamenti «Flores cada semana» finiscono con il conto (le fiorerie lo
          // sanno per email); gli ordini già nati restano alle fiorerie.
          await endBuyerSubscriptionsForDeletion({ userId: user.id }, orderMailDeps());
        },
        afterDelete: async (user) => {
          logger.info({ userId: user.id }, 'conto cliente eliminato');
          await recordBuyerAccountDeleted(user.id);
        },
      },
    },
    // Login con Google solo se configurato (senza chiavi il pulsante non compare).
    socialProviders: google
      ? {
          google: {
            clientId: google.clientId,
            clientSecret: google.clientSecret,
            // Scelta dell'account a ogni accesso: utile sui dispositivi condivisi della fioreria.
            prompt: 'select_account',
            // Stessa regola dell'email/password: senza email verificata, nessuna sessione.
            requireEmailVerification: true,
            // Minimizzazione dei dati: la foto del profilo Google non serve e non si salva.
            mapProfileToUser: () => ({ image: undefined }),
          },
        }
      : {},
    account: {
      // Non chiamiamo API di Google, ma Better Auth conserva i token del provider: cifrati.
      encryptOAuthTokens: true,
      accountLinking: {
        enabled: true,
        // Collegamento automatico a un account esistente solo se l'email è verificata da Google
        // E nel nostro account: un account creato con l'email di un altro e mai confermato non
        // può essere "agganciato" (default di Better Auth, qui esplicito).
        requireLocalEmailVerified: true,
        allowDifferentEmails: false,
        updateUserInfoOnLink: false,
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: true, maxAge: 5 * 60 },
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 100,
      customRules: {
        '/sign-in/email': { window: 60, max: 10 },
        '/sign-up/email': { window: 60, max: 5 },
        '/sign-in/social': { window: 60, max: 10 },
        '/request-password-reset': { window: 300, max: 5 },
        '/send-verification-email': { window: 300, max: 5 },
        '/delete-user': { window: 300, max: 3 },
      },
    },
    advanced: {
      database: { generateId: () => newId() },
      ipAddress: { ipAddressHeaders: [env.TRUSTED_IP_HEADER] },
      useSecureCookies: baseURL.startsWith('https://'),
    },
    databaseHooks: {
      session: {
        create: {
          // Gli utenti sospesi a livello di piattaforma non possono aprire sessioni.
          before: async (session) => {
            const user = await getDb().user.findUnique({
              where: { id: session.userId },
              select: { status: true },
            });
            if (user?.status !== 'ACTIVE') {
              logger.warn({ userId: session.userId }, 'sessione rifiutata: utente non attivo');
              return false;
            }
            return true;
          },
        },
      },
    },
    // Eventi di sicurezza del conto (ADR-077): solo le operazioni riuscite, solo ID.
    hooks: {
      after: createAuthMiddleware(async (ctx) => {
        if (isAPIError(ctx.context.returned)) return;
        const userId = ctx.context.session?.user.id;
        if (!userId) return;
        // Con una sessione già aperta "verify-totp" conferma l'attivazione; all'accesso la
        // sessione ancora non c'è (solo il cookie del secondo passaggio).
        const action =
          ctx.path === '/two-factor/verify-totp'
            ? AUDIT_ACTIONS.securityTwoFactorEnabled
            : ctx.path === '/two-factor/disable'
              ? AUDIT_ACTIONS.securityTwoFactorDisabled
              : ctx.path === '/two-factor/generate-backup-codes'
                ? AUDIT_ACTIONS.securityBackupCodesRegenerated
                : null;
        if (!action) return;
        try {
          await recordAccountSecurityEvent(userId, action);
        } catch (error) {
          logger.error({ err: error, userId }, 'evento di sicurezza del conto non registrato');
        }
      }),
    },
    plugins: [
      // Verifica in due passaggi (ADR-077): app di autenticazione e codici di riserva. Vale per
      // l'accesso con email e password; con Google la protegge l'account Google.
      twoFactor({
        issuer: BRAND.productName,
        backupCodeOptions: { amount: TWO_FACTOR_POLICY.backupCodes },
        trustDeviceMaxAge: TWO_FACTOR_POLICY.trustDeviceDays * 24 * 60 * 60,
      }),
      // Deve restare l'ultimo: scrive i cookie anche dalle server action.
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

const globalForAuth = globalThis as typeof globalThis & { __floralAuth?: Auth };

/** Istanza creata alla prima richiesta (la build non richiede segreti a runtime). */
export function getAuth(): Auth {
  globalForAuth.__floralAuth ??= createAuth();
  return globalForAuth.__floralAuth;
}
