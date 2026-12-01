import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@floral/domain';
import { namespacedKey } from '@/lib/actions';
import { platformLogActionKey } from '@/lib/platform-ui';
import es from '../messages/es-MX.json';
import en from '../messages/en-US.json';
import it_ from '../messages/it-IT.json';

/**
 * Il pannello della piattaforma (ADR-099): ogni codice d'errore nuovo trova il suo testo nelle tre
 * lingue (con la regola di `translateFieldErrors` e `actionError`), e ogni azione del registro della
 * piattaforma ha la sua frase.
 */
function has(messages: unknown, path: string): boolean {
  let node: unknown = messages;
  for (const segment of path.split('.')) {
    if (typeof node !== 'object' || node === null || !(segment in node)) return false;
    node = (node as Record<string, unknown>)[segment];
  }
  return typeof node === 'string';
}

function resolves(messages: unknown, code: string): boolean {
  const validation = namespacedKey(code, 'validation');
  const conflict = namespacedKey(code, 'conflict');
  return (
    has(messages, `validation.${code}`) ||
    has(messages, `errors.conflict.${code}`) ||
    (validation !== null && has(messages, validation)) ||
    (conflict !== null && has(messages, conflict))
  );
}

/** I conflitti dei servizi del pannello, delle pause e delle sospensioni; gli errori dei moduli. */
const CODES = [
  'ai_paused',
  'assistant_paused',
  'tenant_not_active',
  'tenant_not_suspended',
  'tenant_owner_suspended',
  'platform_person_self',
  'platform_person_admin',
  'platform_person_not_active',
  'platform_person_not_suspended',
  'platform_person_not_found',
  'platform_identity_unchecked',
  'platform_shop_unknown',
];

/** Le operazioni della piattaforma dentro una fioreria (CLI e pannello). */
const SHOP_OPERATIONS: readonly string[] = [
  AUDIT_ACTIONS.tenantSuspended,
  AUDIT_ACTIONS.tenantReactivated,
  AUDIT_ACTIONS.subscriptionAssigned,
  AUDIT_ACTIONS.aiCreditsGranted,
  AUDIT_ACTIONS.assistantCreditsGranted,
  AUDIT_ACTIONS.memberAddedByPlatform,
  AUDIT_ACTIONS.orderReviewModerated,
];

/** Le azioni che il registro del pannello mostra: della piattaforma e di sicurezza. */
const LOG_ACTIONS: readonly string[] = Object.values(AUDIT_ACTIONS).filter(
  (action: string) =>
    action.startsWith('platform.') ||
    action.startsWith('security.') ||
    SHOP_OPERATIONS.includes(action),
);

describe('i testi del pannello della piattaforma', () => {
  it.each(CODES)('%s ha il suo testo nelle tre lingue', (code) => {
    expect(resolves(es, code)).toBe(true);
    expect(resolves(it_, code)).toBe(true);
    expect(resolves(en, code)).toBe(true);
  });

  it('ogni azione del registro della piattaforma ha la sua frase nelle tre lingue', () => {
    expect(LOG_ACTIONS.length).toBeGreaterThanOrEqual(25);
    for (const messages of [es, it_, en]) {
      const missing = LOG_ACTIONS.filter(
        (action) => platformLogActionKey(action, (key) => has(messages, key)) === null,
      );
      expect(missing).toEqual([]);
    }
  });

  it('un’azione senza frase usa quella generica', () => {
    expect(platformLogActionKey('catalog.item_created', (key) => has(es, key))).toBeNull();
    expect(platformLogActionKey('platform', (key) => has(es, key))).toBeNull();
    for (const messages of [es, it_, en]) {
      expect(has(messages, 'platform.log.unknownAction')).toBe(true);
    }
  });

  it('i messaggi delle pause e delle fiorerie sospese', () => {
    for (const messages of [es, it_, en]) {
      for (const key of [
        'builder.preview.paused',
        'photos.cutoutPaused',
        'assistant.paused',
        'onboarding.suspended.title',
        'onboarding.suspended.body',
        'onboarding.suspended.write',
        'onboarding.suspended.whatsappText',
        'platform.stepUp.wrong',
        'platform.stepUp.locked',
        'platform.stepUp.format',
        'activity.tenant.suspended',
        'activity.tenant.reactivated',
      ]) {
        expect(has(messages, key), key).toBe(true);
      }
    }
  });
});
