/**
 * Il preventivo per email al cliente del banco (ADR-096), come la conferma degli ordini del banco
 * (ADR-072): solo dalle fiorerie LIVE, al cliente con l'email, mai per il preventivo di una
 * richiesta della vetrina (quello arriva già a chi l'ha chiesto, M5-2).
 *
 * Due ingressi: «Segna come inviato» con la casella «Mandalo anche per email» (`markQuoteSent`) e
 * «Manda per email» su un preventivo già inviato (`emailQuoteToCustomer`). In tutti e due il posto
 * nel contatore (al massimo 5, CHECK nel database) si prende sotto il lock del preventivo, insieme al
 * link pubblico (lo stesso di «Condividi il link»); l'email parte dopo il commit e, se il server di
 * posta non la prende, il posto si restituisce (così «Manda per email» si può ripetere subito).
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  effectiveQuoteStatus,
  formatQuoteNumber,
  isUuid,
  quoteEmailNoticeSchema,
  quoteEmailProblem,
  quoteEmailRecipient,
  todayInTimeZone,
  type QuoteEmailProblem,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError } from '../errors';
import { logger } from '../logger';
import type { EmailMessage } from '../mailer';
import { sendOrderMails, type OrderMailDeps } from '../order-mail';
import { quoteCustomerMailTx } from '../quote-mail';
import { ensureQuotePublicLinkTx } from './public-links';
import { dateToParts, lockQuote } from './quote-internals';
import { applyQuoteTransitionTx } from './quotes';

/** Il posto preso nel contatore e l'email da mandare dopo il commit. */
interface QuoteEmailReservation {
  readonly quoteId: string;
  readonly numberLabel: string;
  readonly previousCount: number;
  readonly previousLastAt: Date | null;
  readonly message: EmailMessage;
}

interface QuoteEmailState {
  readonly id: string;
  readonly number: number;
  readonly status: Parameters<typeof effectiveQuoteStatus>[0];
  readonly validUntil: Date | null;
  readonly serviceRequestId: string | null;
  readonly emailCount: number;
  readonly lastEmailedAt: Date | null;
  readonly customerEmail: string | null;
  readonly tenantMode: 'DEMO' | 'LIVE';
}

/** Quello che serve per decidere se l'email può partire (il preventivo è già bloccato). */
async function readQuoteEmailStateTx(
  tx: TransactionClient,
  ctx: TenantContext,
  quoteId: string,
): Promise<QuoteEmailState | null> {
  const [quote, tenant] = await Promise.all([
    tx.quote.findFirst({
      where: { id: quoteId, tenantId: ctx.tenantId },
      select: {
        id: true,
        number: true,
        status: true,
        validUntil: true,
        serviceRequestId: true,
        emailCount: true,
        lastEmailedAt: true,
        customer: { select: { email: true } },
      },
    }),
    tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { mode: true } }),
  ]);
  if (!quote) return null;
  return {
    id: quote.id,
    number: quote.number,
    status: quote.status,
    validUntil: quote.validUntil,
    serviceRequestId: quote.serviceRequestId,
    emailCount: quote.emailCount,
    lastEmailedAt: quote.lastEmailedAt,
    customerEmail: quote.customer.email,
    tenantMode: tenant.mode,
  };
}

/** Prende il posto nel contatore, crea o riusa il link e prepara l'email (dentro la transazione). */
async function reserveQuoteEmailTx(
  tx: TransactionClient,
  ctx: TenantContext,
  state: QuoteEmailState,
  to: string,
  mail: OrderMailDeps,
): Promise<QuoteEmailReservation> {
  const linkId = await ensureQuotePublicLinkTx(tx, ctx, state);
  await tx.quote.updateMany({
    where: { id: state.id, tenantId: ctx.tenantId },
    data: { emailCount: state.emailCount + 1, lastEmailedAt: new Date() },
  });
  const message = await quoteCustomerMailTx(tx, ctx.tenantId, state.id, { to, linkId }, mail);
  return {
    quoteId: state.id,
    numberLabel: formatQuoteNumber(state.number),
    previousCount: state.emailCount,
    previousLastAt: state.lastEmailedAt,
    message,
  };
}

/**
 * Manda l'email prenotata. Partita: il registro (il numero e quante volte, senza l'indirizzo). Non
 * partita: il posto torna libero (solo se nessun altro invio l'ha preso nel frattempo) e l'errore
 * resta nel log. Dopo l'invio il risultato dice sempre com'è andata davvero: se il database non
 * risponde in quel momento (registro o posto da restituire) l'errore va nel log e non cambia la
 * risposta, così la fioreria non crede «non partita» un'email arrivata (e non la rimanda).
 */
async function deliverQuoteEmail(
  ctx: TenantContext,
  reservation: QuoteEmailReservation,
  mail: OrderMailDeps,
): Promise<boolean> {
  const where = { tenantId: ctx.tenantId, quoteId: reservation.quoteId };
  try {
    await mail.mailer.send(reservation.message);
  } catch (error) {
    logger.error({ err: error, ...where }, 'email del preventivo non inviata');
    try {
      await withTenantContext(getDb(), ctx, (tx) =>
        tx.quote.updateMany({
          where: {
            id: reservation.quoteId,
            tenantId: ctx.tenantId,
            emailCount: reservation.previousCount + 1,
          },
          data: {
            emailCount: reservation.previousCount,
            lastEmailedAt: reservation.previousLastAt,
          },
        }),
      );
    } catch (giveBackError) {
      logger.error({ err: giveBackError, ...where }, 'posto dell’email del preventivo non reso');
    }
    return false;
  }
  try {
    await withTenantContext(getDb(), ctx, (tx) =>
      recordAudit(tx, ctx, {
        action: AUDIT_ACTIONS.quoteEmailed,
        entityType: 'Quote',
        entityId: reservation.quoteId,
        metadata: { number: reservation.numberLabel, count: reservation.previousCount + 1 },
      }),
    );
  } catch (auditError) {
    logger.error({ err: auditError, ...where }, 'registro dell’email del preventivo non scritto');
  }
  return true;
}

export interface MarkQuoteSentResult {
  /** L'email è partita verso il cliente. */
  readonly customerNotified: boolean;
  /** Perché non è partita, se era stata chiesta (`quote_email_failed`: il server di posta). */
  readonly emailProblem: QuoteEmailProblem | 'quote_email_failed' | null;
}

/**
 * «Segna come inviato» con la casella «Mandalo anche per email» (ADR-096): il passaggio a «Inviato»
 * come `changeQuoteStatus` e, se chiesta e possibile, l'email al cliente del banco. Se l'email non
 * può partire (cliente senza email, demo, tetto delle 5) il preventivo è inviato lo stesso e la
 * risposta dice perché.
 */
export async function markQuoteSent(
  ctx: TenantContext,
  quoteId: string,
  rawNotice: unknown,
  mail: OrderMailDeps | null = null,
): Promise<MarkQuoteSentResult> {
  requirePermission(ctx, 'quotes:write');
  if (!isUuid(quoteId)) throw new NotFoundError('Quote');
  const notice = quoteEmailNoticeSchema.parse(rawNotice ?? {});

  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const sent = await applyQuoteTransitionTx(tx, ctx, quoteId, 'SENT', mail);
    if (!sent) return null;
    if (!notice.notifyCustomer) return { sent, reservation: null, problem: null };
    const state = await readQuoteEmailStateTx(tx, ctx, quoteId);
    if (!state) return { sent, reservation: null, problem: null };
    // Appena inviato e dentro la validità: `applyQuoteTransitionTx` rifiuta una data già passata.
    const problem = quoteEmailProblem({
      kind: 'send',
      effectiveStatus: 'SENT',
      fromServiceRequest: state.serviceRequestId !== null,
      tenantMode: state.tenantMode,
      customerEmail: state.customerEmail,
      emailCount: state.emailCount,
      lastEmailedAt: state.lastEmailedAt,
      now: new Date(),
    });
    const to = quoteEmailRecipient({
      requested: true,
      tenantMode: state.tenantMode,
      fromServiceRequest: state.serviceRequestId !== null,
      customerEmail: state.customerEmail,
    });
    if (problem || !to || !mail) {
      return { sent, reservation: null, problem: problem ?? 'quote_email_unavailable' };
    }
    return {
      sent,
      reservation: await reserveQuoteEmailTx(tx, ctx, state, to, mail),
      problem: null,
    };
  });
  if (!result) return notFound(ctx, 'Quote', quoteId);
  if (mail && result.sent.message) await sendOrderMails(mail.mailer, [result.sent.message]);
  if (!result.reservation || !mail) {
    return { customerNotified: false, emailProblem: result.problem };
  }
  const delivered = await deliverQuoteEmail(ctx, result.reservation, mail);
  return {
    customerNotified: delivered,
    emailProblem: delivered ? null : 'quote_email_failed',
  };
}

/**
 * «Manda per email» su un preventivo già inviato (ADR-096): di nuovo non prima di 10 minuti e al
 * massimo 5 volte per preventivo. `quote_email_failed` se il server di posta non la prende (il posto
 * torna libero: si può riprovare subito).
 */
export async function emailQuoteToCustomer(
  ctx: TenantContext,
  quoteId: string,
  mail: OrderMailDeps,
): Promise<void> {
  requirePermission(ctx, 'quotes:write');
  if (!isUuid(quoteId)) throw new NotFoundError('Quote');

  const reservation = await withTenantContext(getDb(), ctx, async (tx) => {
    const locked = await lockQuote(tx, ctx, quoteId);
    if (!locked) return null;
    const state = await readQuoteEmailStateTx(tx, ctx, quoteId);
    if (!state) return null;
    const effectiveStatus = effectiveQuoteStatus(
      state.status,
      dateToParts(state.validUntil),
      todayInTimeZone(ctx.timezone),
    );
    const problem = quoteEmailProblem({
      kind: 'resend',
      effectiveStatus,
      fromServiceRequest: state.serviceRequestId !== null,
      tenantMode: state.tenantMode,
      customerEmail: state.customerEmail,
      emailCount: state.emailCount,
      lastEmailedAt: state.lastEmailedAt,
      now: new Date(),
    });
    if (problem) throw new ConflictError(problem);
    const to = quoteEmailRecipient({
      requested: true,
      tenantMode: state.tenantMode,
      fromServiceRequest: state.serviceRequestId !== null,
      customerEmail: state.customerEmail,
    });
    if (!to) throw new ConflictError('quote_email_no_address');
    return reserveQuoteEmailTx(tx, ctx, state, to, mail);
  });
  if (!reservation) return notFound(ctx, 'Quote', quoteId);
  const delivered = await deliverQuoteEmail(ctx, reservation, mail);
  if (!delivered) throw new ConflictError('quote_email_failed');
}
