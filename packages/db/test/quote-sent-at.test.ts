/**
 * Report → «Preventivi» (ADR-103): la migrazione `quote_sent_at` ricostruisce la data del primo invio
 * dei preventivi di prima dal registro (`quote.status_changed` verso «Inviato»), e per quelli senza
 * registro dall'ultimo cambio di un inviato o dal giorno in cui sono nati. Si prova il pezzo dei
 * dati della migrazione, con il ruolo delle migrazioni, in una transazione annullata.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbClient, disconnectDb, getDb, withSystemContext } from '../src/index';
import { createTestTenant, type TestTenant } from '../src/testing';

const db = getDb();

let tenantA: TestTenant;
let tenantB: TestTenant;

beforeAll(async () => {
  tenantA = await createTestTenant(db, { displayName: 'Florería envíos A' });
  tenantB = await createTestTenant(db, { displayName: 'Florería envíos B' });
});

afterAll(async () => {
  await disconnectDb();
});

/** Le istruzioni dei dati della migrazione: da `app.bypass_rls` acceso alla fine. */
function backfillStatements(): string[] {
  const sql = readFileSync(
    new URL('../prisma/migrations/20261201001200_quote_sent_at/migration.sql', import.meta.url),
    'utf8',
  );
  const statements = sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(/;\s*(?:\n|$)/)
    .map((statement) => statement.trim())
    .filter(Boolean);
  const start = statements.findIndex((statement) => statement.includes("'app.bypass_rls', 'on'"));
  expect(start).toBeGreaterThan(0);
  return statements.slice(start);
}

const at = (iso: string) => new Date(iso);

interface QuoteFixture {
  readonly key: string;
  readonly tenant: () => TestTenant;
  readonly status: 'DRAFT' | 'SENT' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED' | 'CANCELLED';
  readonly createdAt: Date;
  readonly statusChangedAt: Date | null;
  readonly sentAt?: Date;
}

describe('migrazione quote_sent_at: il primo invio dei preventivi di prima', () => {
  it('dal registro (il primo invio), poi l’ultimo cambio di un inviato o la nascita', async () => {
    const fixtures: readonly QuoteFixture[] = [
      // Inviato due volte (in mezzo tornato in bozza) e poi accettato: il primo invio del registro.
      {
        key: 'acceptedWithLog',
        tenant: () => tenantA,
        status: 'ACCEPTED',
        createdAt: at('2026-10-01T10:00:00Z'),
        statusChangedAt: at('2026-10-09T10:00:00Z'),
      },
      // Inviato e poi annullato: resta inviato, con la data del registro.
      {
        key: 'cancelledAfterSend',
        tenant: () => tenantA,
        status: 'CANCELLED',
        createdAt: at('2026-10-02T10:00:00Z'),
        statusChangedAt: at('2026-10-06T10:00:00Z'),
      },
      // Senza registro: un inviato prende l'ultimo cambio, gli altri arrivati al cliente la nascita.
      {
        key: 'sentNoLog',
        tenant: () => tenantA,
        status: 'SENT',
        createdAt: at('2026-10-03T10:00:00Z'),
        statusChangedAt: at('2026-10-04T12:00:00Z'),
      },
      {
        key: 'rejectedNoLog',
        tenant: () => tenantA,
        status: 'REJECTED',
        createdAt: at('2026-10-05T10:00:00Z'),
        statusChangedAt: at('2026-10-08T10:00:00Z'),
      },
      {
        key: 'expiredNoLog',
        tenant: () => tenantA,
        status: 'EXPIRED',
        createdAt: at('2026-10-06T10:00:00Z'),
        statusChangedAt: at('2026-10-20T10:00:00Z'),
      },
      // Mai inviati: niente data.
      {
        key: 'draft',
        tenant: () => tenantA,
        status: 'DRAFT',
        createdAt: at('2026-10-07T10:00:00Z'),
        statusChangedAt: null,
      },
      {
        key: 'cancelledDraft',
        tenant: () => tenantA,
        status: 'CANCELLED',
        createdAt: at('2026-10-08T10:00:00Z'),
        statusChangedAt: at('2026-10-08T11:00:00Z'),
      },
      // Già con la data (scritta dal servizio): non si tocca.
      {
        key: 'alreadySet',
        tenant: () => tenantA,
        status: 'ACCEPTED',
        createdAt: at('2026-10-09T10:00:00Z'),
        statusChangedAt: at('2026-10-12T10:00:00Z'),
        sentAt: at('2026-10-10T10:00:00Z'),
      },
      // Un preventivo dell'altra fioreria, con una riga del registro della fioreria A che porta il
      // suo id: la riga non vale (la fioreria deve essere la stessa); resta in bozza senza data.
      {
        key: 'otherTenant',
        tenant: () => tenantB,
        status: 'DRAFT',
        createdAt: at('2026-10-10T10:00:00Z'),
        statusChangedAt: null,
      },
    ];

    const ids = new Map<string, string>();
    await withSystemContext(
      db,
      { reason: 'test fixture: quotes sent before ADR-103' },
      async (tx) => {
        const customers = new Map<string, string>();
        for (const tenant of [tenantA, tenantB]) {
          const customer = await tx.customer.create({
            data: { tenantId: tenant.tenantId, displayName: 'Cliente envíos' },
            select: { id: true },
          });
          customers.set(tenant.tenantId, customer.id);
        }
        let number = 9000;
        for (const fixture of fixtures) {
          const tenant = fixture.tenant();
          number += 1;
          const quote = await tx.quote.create({
            data: {
              tenantId: tenant.tenantId,
              number,
              customerId: customers.get(tenant.tenantId)!,
              currency: 'MXN',
              status: fixture.status,
              statusChangedAt: fixture.statusChangedAt,
              createdAt: fixture.createdAt,
              sentAt: fixture.sentAt ?? null,
            },
            select: { id: true },
          });
          ids.set(fixture.key, quote.id);
        }
        const log = (tenantId: string, quoteId: string, to: string, createdAt: Date) => ({
          tenantId,
          action: 'quote.status_changed',
          entityType: 'Quote',
          entityId: quoteId,
          metadata: { number: 'COT-9000', from: 'DRAFT', to },
          createdAt,
        });
        await tx.auditLog.createMany({
          data: [
            log(tenantA.tenantId, ids.get('acceptedWithLog')!, 'SENT', at('2026-10-02T09:00:00Z')),
            log(tenantA.tenantId, ids.get('acceptedWithLog')!, 'DRAFT', at('2026-10-03T09:00:00Z')),
            log(tenantA.tenantId, ids.get('acceptedWithLog')!, 'SENT', at('2026-10-04T09:00:00Z')),
            log(
              tenantA.tenantId,
              ids.get('acceptedWithLog')!,
              'ACCEPTED',
              at('2026-10-09T10:00:00Z'),
            ),
            log(
              tenantA.tenantId,
              ids.get('cancelledAfterSend')!,
              'SENT',
              at('2026-10-03T08:00:00Z'),
            ),
            log(tenantA.tenantId, ids.get('alreadySet')!, 'SENT', at('2026-10-01T00:00:00Z')),
            log(tenantA.tenantId, ids.get('otherTenant')!, 'SENT', at('2026-10-11T00:00:00Z')),
          ],
        });
      },
    );

    const ownerUrl = process.env.DATABASE_MIGRATION_URL;
    if (!ownerUrl) throw new Error('DATABASE_MIGRATION_URL mancante nei test di integrazione');
    const owner = createDbClient({ connectionString: ownerUrl, poolMax: 1 });
    const rollback = new Error('rollback');
    try {
      // Tutto in una transazione annullata: il database dei test è condiviso con gli altri file.
      await owner
        .$transaction(
          async (tx) => {
            const read = async () => {
              await tx.$executeRawUnsafe(`SELECT set_config('app.bypass_rls', 'on', true)`);
              const rows = await tx.$queryRawUnsafe<{ id: string; sentAt: Date | null }[]>(
                `SELECT "id"::text AS id, "sentAt" FROM "Quote" WHERE "id" = ANY($1::uuid[])`,
                [...ids.values()],
              );
              await tx.$executeRawUnsafe(`SELECT set_config('app.bypass_rls', '', true)`);
              const byId = new Map(rows.map((row) => [row.id, row.sentAt?.toISOString() ?? null]));
              return Object.fromEntries([...ids].map(([key, id]) => [key, byId.get(id) ?? null]));
            };
            const expected = {
              acceptedWithLog: '2026-10-02T09:00:00.000Z',
              cancelledAfterSend: '2026-10-03T08:00:00.000Z',
              sentNoLog: '2026-10-04T12:00:00.000Z',
              rejectedNoLog: '2026-10-05T10:00:00.000Z',
              expiredNoLog: '2026-10-06T10:00:00.000Z',
              draft: null,
              cancelledDraft: null,
              alreadySet: '2026-10-10T10:00:00.000Z',
              otherTenant: null,
            };
            for (const statement of backfillStatements()) await tx.$executeRawUnsafe(statement);
            expect(await read()).toEqual(expected);
            // Si può rieseguire: niente cambia, e la RLS è di nuovo chiusa.
            for (const statement of backfillStatements()) await tx.$executeRawUnsafe(statement);
            expect(await read()).toEqual(expected);
            const bypass = await tx.$queryRawUnsafe<{ value: string }[]>(
              `SELECT coalesce(current_setting('app.bypass_rls', true), '') AS value`,
            );
            expect(bypass[0]?.value).toBe('');
            throw rollback;
          },
          // I 5 secondi di Prisma non bastano con la CI lenta: la transazione resta aperta per tutto
          // il controllo.
          { timeout: 60_000, maxWait: 10_000 },
        )
        .catch((error: unknown) => {
          if (error !== rollback) throw error;
        });
    } finally {
      await owner.$disconnect();
    }
  });
});
