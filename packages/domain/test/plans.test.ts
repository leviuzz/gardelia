import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLAN_CODE,
  FEATURE_ENTITLEMENTS,
  LEGACY_PLAN_CODES,
  NO_ENTITLEMENTS,
  PLAN_CODES,
  PLAN_FEATURES_ENFORCED,
  allFeaturesIncluded,
  effectiveEntitlements,
  isPlanCode,
  isRecordedPlanCode,
  isSubscriptionStatus,
  lowestPlanWith,
  parseEntitlements,
  planChangeBlockers,
  seatLimit,
  seatsFull,
  seatsUsed,
  subscriptionGrantsAccess,
  type PlanEntitlements,
} from '../src/plans';

const ESSENTIAL: PlanEntitlements = {
  bouquetBuilder: false,
  inventory: false,
  floralCare: false,
  storefrontDesigner: false,
  aiPreviewsPerMonth: 0,
  includedUsers: 2,
};
const PROFESSIONAL: PlanEntitlements = {
  bouquetBuilder: true,
  inventory: true,
  floralCare: true,
  storefrontDesigner: false,
  aiPreviewsPerMonth: 15,
  includedUsers: 3,
};
const PREMIUM: PlanEntitlements = {
  ...PROFESSIONAL,
  storefrontDesigner: true,
  aiPreviewsPerMonth: 30,
  includedUsers: 5,
};

describe('livelli del piano (D-23)', () => {
  it('tre livelli dal più basso al più alto; senza abbonamento vale l’Esencial', () => {
    expect(PLAN_CODES).toEqual(['ESSENTIAL', 'PROFESSIONAL', 'PREMIUM']);
    expect(DEFAULT_PLAN_CODE).toBe('ESSENTIAL');
  });

  it('i codici di prima restano solo per il registro', () => {
    expect(LEGACY_PLAN_CODES).toEqual(['BASIC', 'PLUS']);
    expect(isPlanCode('PLUS')).toBe(false);
    expect(isPlanCode('BASIC')).toBe(false);
    expect(isPlanCode('PROFESSIONAL')).toBe(true);
    expect(isPlanCode('professional')).toBe(false);
    // Nel registro si mostrano con il loro nome («Plus», «Basic»).
    for (const code of ['PLUS', 'BASIC', 'ESSENTIAL', 'PROFESSIONAL', 'PREMIUM']) {
      expect(isRecordedPlanCode(code)).toBe(true);
    }
    expect(isRecordedPlanCode('GOLD')).toBe(false);
    expect(isRecordedPlanCode('plus')).toBe(false);
    expect(isRecordedPlanCode(undefined)).toBe(false);
  });

  it('le funzioni a interruttore comprendono «Disegna il tuo ramo»', () => {
    expect(FEATURE_ENTITLEMENTS).toEqual([
      'bouquetBuilder',
      'inventory',
      'floralCare',
      'storefrontDesigner',
    ]);
  });
});

describe('entitlements dei piani', () => {
  it('legge gli entitlements validi dal JSON del database', () => {
    expect(parseEntitlements(PREMIUM)).toEqual(PREMIUM);
    expect(parseEntitlements({ bouquetBuilder: true, aiPreviewsPerMonth: 25 })).toEqual({
      ...NO_ENTITLEMENTS,
      bouquetBuilder: true,
      aiPreviewsPerMonth: 25,
    });
  });

  it('fail closed: valori mancanti o malformati non danno accesso', () => {
    expect(parseEntitlements(null)).toEqual(NO_ENTITLEMENTS);
    expect(parseEntitlements('PLUS')).toEqual(NO_ENTITLEMENTS);
    expect(parseEntitlements([])).toEqual(NO_ENTITLEMENTS);
    expect(parseEntitlements({})).toEqual(NO_ENTITLEMENTS);
    expect(parseEntitlements({ bouquetBuilder: 'yes', aiPreviewsPerMonth: -3 })).toEqual(
      NO_ENTITLEMENTS,
    );
    expect(parseEntitlements({ bouquetBuilder: true, aiPreviewsPerMonth: 2.5 })).toMatchObject({
      bouquetBuilder: true,
      aiPreviewsPerMonth: 0,
    });
    expect(parseEntitlements({ inventory: 'yes' }).inventory).toBe(false);
  });

  it('gli utenti inclusi: senza un numero valido solo il titolare', () => {
    expect(NO_ENTITLEMENTS.includedUsers).toBe(1);
    expect(parseEntitlements({ includedUsers: 0 }).includedUsers).toBe(1);
    expect(parseEntitlements({ includedUsers: 2.5 }).includedUsers).toBe(1);
    expect(parseEntitlements({ includedUsers: '3' }).includedUsers).toBe(1);
    expect(parseEntitlements({ includedUsers: 5 }).includedUsers).toBe(5);
  });

  it('«Disegna il tuo ramo» vale solo con il Designer', () => {
    expect(parseEntitlements({ storefrontDesigner: true }).storefrontDesigner).toBe(false);
    expect(
      parseEntitlements({ storefrontDesigner: true, bouquetBuilder: true }).storefrontDesigner,
    ).toBe(true);
  });
});

describe('stato dell’abbonamento', () => {
  const now = new Date('2026-11-21T12:00:00Z');

  it('pilota, prova e attivo danno accesso; cancellato no', () => {
    for (const status of ['PILOT', 'TRIALING', 'ACTIVE'] as const) {
      expect(subscriptionGrantsAccess({ status, currentPeriodEnd: null }, now)).toBe(true);
    }
    expect(subscriptionGrantsAccess({ status: 'CANCELLED', currentPeriodEnd: null }, now)).toBe(
      false,
    );
  });

  it('a periodo terminato l’accesso decade (anche esattamente alla scadenza)', () => {
    const ended = new Date('2026-11-21T11:59:59Z');
    expect(subscriptionGrantsAccess({ status: 'ACTIVE', currentPeriodEnd: ended }, now)).toBe(
      false,
    );
    expect(subscriptionGrantsAccess({ status: 'PILOT', currentPeriodEnd: now }, now)).toBe(false);
    const future = new Date('2026-12-21T12:00:00Z');
    expect(subscriptionGrantsAccess({ status: 'TRIALING', currentPeriodEnd: future }, now)).toBe(
      true,
    );
  });

  it('riconosce solo stati noti', () => {
    expect(isSubscriptionStatus('PILOT')).toBe(true);
    expect(isSubscriptionStatus('PAST_DUE')).toBe(false);
  });
});

describe('fase di prova per fioreria (D-29, ADR-102)', () => {
  it('oggi la fase di prova è accesa', () => {
    expect(PLAN_FEATURES_ENFORCED).toBe(false);
  });

  it('nella fase di prova: senza abbonamento valido o «Pilota» tutto; «Attivo» e «Prova» il livello', () => {
    expect(allFeaturesIncluded(null, false)).toBe(true);
    expect(allFeaturesIncluded({ status: 'PILOT' }, false)).toBe(true);
    expect(allFeaturesIncluded({ status: 'ACTIVE' }, false)).toBe(false);
    expect(allFeaturesIncluded({ status: 'TRIALING' }, false)).toBe(false);
  });

  it('finita la fase di prova: senza abbonamento il livello predefinito, «Pilota» resta tutto', () => {
    expect(allFeaturesIncluded(null, true)).toBe(false);
    expect(allFeaturesIncluded({ status: 'PILOT' }, true)).toBe(true);
    expect(allFeaturesIncluded({ status: 'ACTIVE' }, true)).toBe(false);
  });

  it('con tutto incluso ogni funzione è accesa; immagini e utenti restano del livello', () => {
    expect(effectiveEntitlements(ESSENTIAL, true)).toEqual({
      bouquetBuilder: true,
      inventory: true,
      floralCare: true,
      storefrontDesigner: true,
      aiPreviewsPerMonth: 0,
      includedUsers: 2,
    });
    expect(effectiveEntitlements(ESSENTIAL, false)).toEqual(ESSENTIAL);
  });
});

describe('utenti del livello', () => {
  it('il limite è quello del livello più gli extra; nessuno con tutto incluso', () => {
    expect(seatLimit({ allFeaturesIncluded: false, includedUsers: 3, extraUsers: 0 })).toBe(3);
    expect(seatLimit({ allFeaturesIncluded: false, includedUsers: 3, extraUsers: 2 })).toBe(5);
    expect(seatLimit({ allFeaturesIncluded: true, includedUsers: 2, extraUsers: 0 })).toBeNull();
  });

  it('contano i membri attivi e gli inviti in attesa', () => {
    expect(seatsUsed({ activeMembers: 1, pendingInvitations: 1 })).toBe(2);
  });

  it('un posto in più non passa quando il limite è raggiunto (o superato)', () => {
    expect(seatsFull(2, 1)).toBe(false);
    expect(seatsFull(2, 2)).toBe(true);
    expect(seatsFull(2, 4)).toBe(true);
    expect(seatsFull(null, 40)).toBe(false);
  });
});

describe('il livello per l’invito all’upgrade', () => {
  const plans = [
    { code: 'PREMIUM' as const, entitlements: PREMIUM },
    { code: 'ESSENTIAL' as const, entitlements: ESSENTIAL },
    { code: 'PROFESSIONAL' as const, entitlements: PROFESSIONAL },
  ];

  it('il più basso che include la funzione, in qualunque ordine arrivino i livelli', () => {
    expect(lowestPlanWith('inventory', plans)).toBe('PROFESSIONAL');
    expect(lowestPlanWith('floralCare', plans)).toBe('PROFESSIONAL');
    expect(lowestPlanWith('storefrontDesigner', plans)).toBe('PREMIUM');
  });

  it('nessuno se nessun livello la include', () => {
    expect(lowestPlanWith('storefrontDesigner', plans.slice(1))).toBeNull();
    expect(lowestPlanWith('inventory', [])).toBeNull();
  });
});

describe('scendere di livello', () => {
  it('senza Floral Care si ferma con contratti o abbonamenti attivi', () => {
    expect(
      planChangeBlockers(ESSENTIAL, { activeCareContracts: 2, activeDeliverySubscriptions: 1 }),
    ).toEqual(['care_contracts', 'delivery_subscriptions']);
    expect(
      planChangeBlockers(ESSENTIAL, { activeCareContracts: 0, activeDeliverySubscriptions: 1 }),
    ).toEqual(['delivery_subscriptions']);
    expect(
      planChangeBlockers(ESSENTIAL, { activeCareContracts: 0, activeDeliverySubscriptions: 0 }),
    ).toEqual([]);
  });

  it('con Floral Care nel livello dopo (o tutto incluso) nessun blocco', () => {
    expect(
      planChangeBlockers(PROFESSIONAL, { activeCareContracts: 3, activeDeliverySubscriptions: 2 }),
    ).toEqual([]);
    expect(
      planChangeBlockers(effectiveEntitlements(ESSENTIAL, true), {
        activeCareContracts: 3,
        activeDeliverySubscriptions: 2,
      }),
    ).toEqual([]);
  });
});
