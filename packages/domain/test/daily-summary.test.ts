import { describe, expect, it } from 'vitest';
import {
  buildDailySummary,
  DAILY_SUMMARY_LIMITS,
  dailySummaryEnabled,
  dailySummarySections,
  dailySummarySettingsSchema,
  type DailySummaryOrderRow,
  type DailySummaryShopData,
} from '../src/daily-summary';

const ME = '0193a0b0-0000-7000-8000-000000000001';
const OTHER = '0193a0b0-0000-7000-8000-000000000002';

function order(overrides: Partial<DailySummaryOrderRow> = {}): DailySummaryOrderRow {
  return {
    numberLabel: 'PED-0001',
    windowStartMinutes: 600,
    windowEndMinutes: 840,
    mode: 'DELIVERY',
    zone: 'Centro',
    pendingAcceptance: false,
    assignedMembershipId: null,
    ...overrides,
  };
}

const EMPTY: DailySummaryShopData = {
  ordersToday: [],
  visitsToday: [],
  ordersTomorrow: { deliveries: 0, pickups: 0 },
  visitsTomorrow: 0,
  occasions: [],
};

describe('chi riceve il riassunto del giorno', () => {
  it('acceso di default per proprietario e gerente, spento per lo staff', () => {
    expect(dailySummaryEnabled('OWNER', null)).toBe(true);
    expect(dailySummaryEnabled('MANAGER', null)).toBe(true);
    expect(dailySummaryEnabled('STAFF', null)).toBe(false);
  });

  it('la scelta della persona vale sopra il default', () => {
    expect(dailySummaryEnabled('OWNER', false)).toBe(false);
    expect(dailySummaryEnabled('STAFF', true)).toBe(true);
  });

  it('la casella di «Le mie notifiche»', () => {
    expect(dailySummarySettingsSchema.parse({ dailySummary: 'on' }).dailySummary).toBe(true);
    expect(dailySummarySettingsSchema.parse({}).dailySummary).toBe(false);
  });

  it('le visite solo con Floral Care nel piano', () => {
    expect(dailySummarySections('STAFF', { floralCare: true })).toEqual({
      orders: true,
      visits: true,
      occasions: true,
    });
    expect(dailySummarySections('OWNER', { floralCare: false }).visits).toBe(false);
  });
});

describe('cosa dice il riassunto', () => {
  const recipient = { role: 'OWNER' as const, membershipId: ME, floralCare: true };

  it('niente da dire: nessuna email', () => {
    expect(buildDailySummary(EMPTY, recipient)).toBeNull();
  });

  it('gli ordini di oggi in ordine di fascia, i senza fascia in fondo, «(tú)» su quelli assegnati', () => {
    const summary = buildDailySummary(
      {
        ...EMPTY,
        ordersToday: [
          order({ numberLabel: 'PED-0003', windowStartMinutes: null, windowEndMinutes: null }),
          order({ numberLabel: 'PED-0002', windowStartMinutes: 900, assignedMembershipId: ME }),
          order({ numberLabel: 'PED-0001', windowStartMinutes: 540, mode: 'PICKUP', zone: null }),
          order({ numberLabel: 'PED-0004', pendingAcceptance: true, assignedMembershipId: OTHER }),
        ],
      },
      recipient,
    );
    expect(summary?.orders?.rows.map((row) => row.numberLabel)).toEqual([
      'PED-0001',
      'PED-0004',
      'PED-0002',
      'PED-0003',
    ]);
    expect(summary?.orders).toMatchObject({
      total: 4,
      deliveries: 3,
      pickups: 1,
      pending: 1,
      mine: 1,
    });
    expect(summary?.orders?.rows.find((row) => row.numberLabel === 'PED-0002')?.mine).toBe(true);
  });

  it('al massimo 25 righe, con il totale vero', () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      order({ numberLabel: `PED-${String(i + 1).padStart(4, '0')}` }),
    );
    const summary = buildDailySummary({ ...EMPTY, ordersToday: many }, recipient);
    expect(summary?.orders?.rows).toHaveLength(DAILY_SUMMARY_LIMITS.listMax);
    expect(summary?.orders?.total).toBe(30);
  });

  it('solo i numeri di domani bastano per mandarlo', () => {
    const summary = buildDailySummary(
      { ...EMPTY, ordersTomorrow: { deliveries: 2, pickups: 1 }, visitsTomorrow: 1 },
      recipient,
    );
    expect(summary?.tomorrow).toEqual({ deliveries: 2, pickups: 1, visits: 1 });
    expect(summary?.orders?.total).toBe(0);
  });

  it('le date speciali entro 7 giorni, le più vicine prima', () => {
    const occasion = (daysUntil: number, customerName: string) => ({
      daysUntil,
      month: 12,
      day: 1 + daysUntil,
      type: 'BIRTHDAY' as const,
      label: null,
      personName: null,
      customerName,
    });
    const summary = buildDailySummary(
      {
        ...EMPTY,
        occasions: [occasion(5, 'Bea'), occasion(0, 'Ana'), occasion(8, 'Caro')],
      },
      recipient,
    );
    expect(summary?.occasions?.rows.map((row) => row.customerName)).toEqual(['Ana', 'Bea']);
    expect(summary?.occasions?.total).toBe(2);
  });

  it('senza Floral Care le visite non ci sono, e da sole non fanno partire il riassunto', () => {
    const data: DailySummaryShopData = {
      ...EMPTY,
      visitsToday: [
        {
          startMinutes: 600,
          endMinutes: 720,
          customerName: 'Oficinas Sol',
          assigneeName: 'Ana',
          assignedMembershipId: ME,
        },
      ],
      visitsTomorrow: 2,
    };
    expect(buildDailySummary(data, { ...recipient, floralCare: false })).toBeNull();
    const withCare = buildDailySummary(data, recipient);
    expect(withCare?.visits).toMatchObject({ total: 1, mine: 1 });
    expect(withCare?.tomorrow.visits).toBe(2);
    expect(withCare?.tomorrow.deliveries).toBe(0);
  });
});
