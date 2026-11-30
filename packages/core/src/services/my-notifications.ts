/**
 * «Le mie notifiche» (ADR-096): le email che una persona della squadra riceve da una fioreria. Oggi
 * il riassunto del giorno: acceso di default per proprietario e gerente, spento per lo staff
 * (PROPOSTO), e ognuno lo cambia per sé. Ogni ruolo cambia solo la sua riga (`ctx.membershipId`),
 * mai quella di un altro: per questo basta `tenant:read`, che hanno tutti.
 */
import { getDb, withTenantContext } from '@floral/db';
import {
  AUDIT_ACTIONS,
  dailySummaryDefault,
  dailySummaryEnabled,
  dailySummarySections,
  dailySummarySettingsSchema,
  toFieldErrors,
  type DailySummarySections,
} from '@floral/domain';
import { recordAudit } from '../audit';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { NotFoundError, ValidationError } from '../errors';
import { getEntitlements } from './billing';

export interface MyNotificationSettingsDto {
  readonly dailySummary: {
    /** Acceso adesso (la scelta della persona o il default del ruolo). */
    readonly on: boolean;
    /** La persona non ha ancora scelto: vale il default del suo ruolo. */
    readonly byDefault: boolean;
    /** Il default del ruolo (acceso per proprietario e gerente). */
    readonly roleDefault: boolean;
    /** Cosa contiene per questa persona: solo quello che il suo ruolo può vedere. */
    readonly sections: DailySummarySections;
  };
  /** Le fiorerie di prova (demo) non mandano email alla squadra (ADR-016). */
  readonly emailsSent: boolean;
}

export async function getMyNotificationSettings(
  ctx: TenantContext,
): Promise<MyNotificationSettingsDto> {
  requirePermission(ctx, 'tenant:read');
  return withTenantContext(getDb(), ctx, async (tx) => {
    const membership = await tx.membership.findFirst({
      where: { tenantId: ctx.tenantId, id: ctx.membershipId },
      select: { role: true, dailySummary: true },
    });
    if (!membership) throw new NotFoundError('Membership');
    const entitlements = await getEntitlements(ctx, tx);
    return {
      dailySummary: {
        on: dailySummaryEnabled(membership.role, membership.dailySummary),
        byDefault: membership.dailySummary === null,
        roleDefault: dailySummaryDefault(membership.role),
        sections: dailySummarySections(membership.role, { floralCare: entitlements.floralCare }),
      },
      emailsSent: ctx.mode === 'LIVE',
    };
  });
}

/**
 * Accende o spegne il riassunto del giorno per chi è collegato. Salva sempre la scelta (anche se è
 * uguale al default del ruolo: da lì in poi vale quella); il registro solo se cambia qualcosa.
 */
export async function updateMyNotificationSettings(
  ctx: TenantContext,
  rawInput: unknown,
): Promise<void> {
  requirePermission(ctx, 'tenant:read');
  const parsed = dailySummarySettingsSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const next = parsed.data.dailySummary;
  await withTenantContext(getDb(), ctx, async (tx) => {
    const membership = await tx.membership.findFirst({
      where: { tenantId: ctx.tenantId, id: ctx.membershipId },
      select: { role: true, dailySummary: true },
    });
    if (!membership) throw new NotFoundError('Membership');
    const before = dailySummaryEnabled(membership.role, membership.dailySummary);
    if (membership.dailySummary === next) return;
    await tx.membership.updateMany({
      where: { tenantId: ctx.tenantId, id: ctx.membershipId },
      data: { dailySummary: next },
    });
    if (before === next) return;
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.memberDailySummaryChanged,
      entityType: 'Membership',
      entityId: ctx.membershipId,
      metadata: { on: next, via: 'settings' },
    });
  });
}
