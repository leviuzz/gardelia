import { describe, expect, it } from 'vitest';
import {
  FEATURE_ENTITLEMENTS,
  LEGACY_PLAN_CODES,
  PLAN_CODES,
  SUBSCRIPTION_STATUSES,
} from '@floral/domain';
import es from '../messages/es-MX.json';
import en from '../messages/en-US.json';
import it_ from '../messages/it-IT.json';

/**
 * I livelli del piano (D-23, ADR-102): nomi, funzioni, stati e i conflitti nuovi hanno il loro
 * testo nelle tre lingue. Le righe vecchie del registro dicono ancora «Plus» e «Basic».
 */
function has(messages: unknown, path: string): boolean {
  let node: unknown = messages;
  for (const segment of path.split('.')) {
    if (typeof node !== 'object' || node === null || !(segment in node)) return false;
    node = (node as Record<string, unknown>)[segment];
  }
  return typeof node === 'string' && node.length > 0;
}

const LANGUAGES = [
  ['es-MX', es],
  ['it-IT', it_],
  ['en-US', en],
] as const;

/** I conflitti dei livelli: posti finiti, cambi bloccati, «Fiori ogni settimana» fuori livello. */
const CONFLICTS = [
  'team_full',
  'plan_change_care_contracts',
  'plan_change_delivery_subscriptions',
  'service_weekly_not_included',
];

describe('i testi dei livelli del piano', () => {
  it.each(LANGUAGES)(
    '%s: i nomi dei livelli, anche quelli di prima nel registro',
    (_, messages) => {
      for (const code of [...PLAN_CODES, ...LEGACY_PLAN_CODES]) {
        expect(has(messages, `plans.names.${code}`), code).toBe(true);
      }
      for (const status of SUBSCRIPTION_STATUSES) {
        expect(has(messages, `plans.statuses.${status}`), status).toBe(true);
      }
    },
  );

  it.each(LANGUAGES)('%s: ogni funzione del livello ha titolo e testo', (_, messages) => {
    for (const feature of FEATURE_ENTITLEMENTS) {
      // L'inventario ha i suoi testi nel namespace dell'inventario (ADR-060).
      const base = feature === 'inventory' ? 'inventory.planFeature' : `plans.features.${feature}`;
      expect(has(messages, `${base}.title`), feature).toBe(true);
      expect(has(messages, `${base}.body`), feature).toBe(true);
      expect(has(messages, `platform.shop.plan.features.${feature}`), feature).toBe(true);
    }
  });

  it.each(LANGUAGES)('%s: i conflitti nuovi', (_, messages) => {
    for (const code of CONFLICTS) {
      expect(has(messages, `errors.conflict.${code}`), code).toBe(true);
    }
  });

  it.each(LANGUAGES)('%s: confronto, utenti e pannello', (_, messages) => {
    for (const key of [
      'plans.compare.title',
      'plans.compare.users',
      'plans.compare.images',
      'plans.compare.extraUsers',
      'plans.compare.whatsappText',
      'plans.featureStates.upgrade',
      'plans.features.teamLimit.body',
      'team.seats',
      'team.seatsFull',
      'team.seePlan',
      'platform.shop.plan.extraUsersLabel',
      'platform.shop.plan.seats',
      'platform.shop.plan.seatsUnlimited',
      'catalog.designer.planMissing',
      'storeServices.weeklyNotIncluded',
      'storeServices.seePlan',
    ]) {
      expect(has(messages, key), key).toBe(true);
    }
  });

  it('i nomi dei livelli sono nomi del prodotto: uguali nelle tre lingue', () => {
    for (const code of PLAN_CODES) {
      const name = (es.plans.names as Record<string, string>)[code];
      expect((it_.plans.names as Record<string, string>)[code]).toBe(name);
      expect((en.plans.names as Record<string, string>)[code]).toBe(name);
    }
  });
});
