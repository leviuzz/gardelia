import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { PlatformLogRowDto } from '@floral/core/admin';
import {
  AUDIT_ACTIONS,
  ORDER_REVIEW_DECISIONS,
  PLATFORM_MEMBER_ROLES,
  PLATFORM_SWITCHES,
  isRecordedPlanCode,
  isSubscriptionStatus,
} from '@floral/domain';
import { platformLogActionKey, platformLogNote, PLATFORM_TIME_ZONE } from '@/lib/platform-ui';
import { platformRoutes } from '@/lib/routes';

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** Un valore dei metadati solo se è uno di quelli attesi (i metadati vengono dal database). */
function oneOf<T extends string>(options: readonly T[], value: unknown): T | null {
  return options.find((option) => option === value) ?? null;
}

/**
 * Il dettaglio di un'azione dai suoi metadati (mai dati personali: solo codici e numeri): quale
 * interruttore, quale piano, quanti crediti, quale ruolo, quale decisione.
 */
function detailOf(row: PlatformLogRowDto, t: Translate): string | null {
  const meta = row.metadata;
  switch (row.action) {
    case AUDIT_ACTIONS.platformSwitchChanged: {
      const name = oneOf(PLATFORM_SWITCHES, meta.switch);
      if (!name) return null;
      return t('platform.log.details.switch', {
        name: t(`platform.switches.names.${name}`),
        state: meta.paused === true ? t('platform.switches.paused') : t('platform.switches.on'),
      });
    }
    case AUDIT_ACTIONS.subscriptionAssigned: {
      const { planCode, status, extraUsers } = meta;
      if (!isRecordedPlanCode(planCode) || !isSubscriptionStatus(status)) return null;
      const plan = `${t(`plans.names.${planCode}`)} · ${t(`plans.statuses.${status}`)}`;
      // Utenti extra (ADR-102): solo se ce ne sono; le righe di prima non li hanno.
      return typeof extraUsers === 'number' && extraUsers > 0
        ? `${plan} · ${t('plans.compare.extraUsers', { count: extraUsers })}`
        : plan;
    }
    case AUDIT_ACTIONS.aiCreditsGranted:
    case AUDIT_ACTIONS.assistantCreditsGranted:
      return typeof meta.units === 'number'
        ? t('platform.log.details.credits', { count: meta.units })
        : null;
    case AUDIT_ACTIONS.memberAddedByPlatform: {
      const role = oneOf(PLATFORM_MEMBER_ROLES, meta.role);
      return role ? t(`roles.${role}`) : null;
    }
    case AUDIT_ACTIONS.orderReviewModerated: {
      const decision = oneOf(ORDER_REVIEW_DECISIONS, meta.decision);
      return decision ? t(`platform.reviews.decisions.${decision}`) : null;
    }
    default:
      return null;
  }
}

/**
 * Le righe del registro della piattaforma (ADR-099): quando (fuso del Messico), cosa, chi, da dove
 * (pannello o GitHub) e quale fioreria, con la nota interna se c'è. Nel registro e nella storia di
 * una fioreria (`showShop` falso: la fioreria è quella della scheda).
 */
export async function PlatformLogRows({
  rows,
  showShop = true,
  testId,
}: {
  readonly rows: readonly PlatformLogRowDto[];
  readonly showShop?: boolean;
  readonly testId?: string;
}) {
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  const translate: Translate = (key, values) => t(key, values);
  return (
    <ul className="divide-y rounded-xl border text-sm" data-testid={testId}>
      {rows.map((row) => {
        const key = platformLogActionKey(row.action, (candidate) => t.has(candidate));
        const what = key ? t(key) : t('platform.log.unknownAction', { action: row.action });
        const detail = detailOf(row, translate);
        const note = platformLogNote(row.metadata);
        return (
          <li
            key={row.id}
            className="grid gap-1 p-3 sm:grid-cols-[9.5rem_minmax(0,1fr)] sm:gap-4 sm:p-4"
          >
            <time
              dateTime={row.createdAt.toISOString()}
              className="text-xs text-muted-foreground tabular-nums sm:pt-0.5"
            >
              {format.dateTime(row.createdAt, {
                dateStyle: 'medium',
                timeStyle: 'short',
                timeZone: PLATFORM_TIME_ZONE,
              })}
            </time>
            <div className="min-w-0 space-y-0.5">
              <p className="font-medium break-words">
                {what}
                {detail ? (
                  <span className="font-normal text-muted-foreground"> · {detail}</span>
                ) : null}
              </p>
              <p className="text-xs break-words text-muted-foreground">
                {row.actor?.email ?? t('platform.log.noActor')}
                {row.via ? ` · ${t(`platform.log.via.${row.via}`)}` : null}
                {showShop && row.shop ? (
                  <>
                    {' · '}
                    <Link
                      href={platformRoutes.shop(row.shop.id)}
                      prefetch={false}
                      className="font-medium text-foreground hover:underline"
                    >
                      {row.shop.name}
                    </Link>
                  </>
                ) : null}
              </p>
              {note ? (
                <p className="text-xs break-words">{t('platform.log.note', { note })}</p>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
