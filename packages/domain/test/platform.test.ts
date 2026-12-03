import { describe, expect, it } from 'vitest';
import {
  PLATFORM_ALERTS,
  PLATFORM_STEP_UP,
  parsePlatformLogQuery,
  parsePlatformShopQuery,
  platformCreditsSchema,
  platformMemberSchema,
  platformPeriodEnd,
  platformPersonBlocker,
  platformPersonSearchSchema,
  platformPlanSchema,
  platformQueueAlert,
  platformReactivationSchema,
  platformSpendAlert,
  platformStepUpCode,
  platformSuspensionSchema,
  platformSwitchSchema,
  platformTwoFactorResetSchema,
  stepUpLockedUntil,
  stepUpLookbackStart,
  tenantSuspensionProblem,
} from '../src/index';

/** Pannello della piattaforma (ADR-099): il codice a ogni modifica, i moduli, le sospensioni. */

const minute = 60_000;
const now = new Date('2026-12-01T12:00:00Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * minute);

function issues(result: {
  success: boolean;
  error?: { issues: { path: PropertyKey[]; message: string }[] };
}) {
  return Object.fromEntries(
    (result.error?.issues ?? []).map((i) => [String(i.path[0]), i.message]),
  );
}

describe("il codice dell'app a ogni modifica", () => {
  it('6 cifre, spazi ignorati; altro formato = null (non conta come errore)', () => {
    expect(platformStepUpCode('123 456')).toBe('123456');
    expect(platformStepUpCode('12345')).toBeNull();
    expect(platformStepUpCode('12a456')).toBeNull();
    expect(platformStepUpCode(undefined)).toBeNull();
  });

  it("5 codici sbagliati entro 15 minuti bloccano per 15 minuti dall'ultimo", () => {
    expect(PLATFORM_STEP_UP).toEqual({ maxFailures: 5, windowMinutes: 15 });
    const four = [ago(10), ago(8), ago(6), ago(4)];
    expect(stepUpLockedUntil(four, now)).toBeNull();
    const five = [...four, ago(2)];
    expect(stepUpLockedUntil(five, now)?.toISOString()).toBe(
      new Date(ago(2).getTime() + 15 * minute).toISOString(),
    );
    // A blocco finito le modifiche tornano possibili.
    expect(stepUpLockedUntil(five, new Date(ago(2).getTime() + 15 * minute))).toBeNull();
  });

  it('5 errori sparsi in più di 15 minuti non bloccano; quelli nel futuro non contano', () => {
    expect(stepUpLockedUntil([ago(29), ago(22), ago(16), ago(9), ago(1)], now)).toBeNull();
    const future = new Date(now.getTime() + minute);
    expect(stepUpLockedUntil([ago(4), ago(3), ago(2), ago(1), future], now)).toBeNull();
  });

  it("il blocco dura 15 minuti dall'ultimo errore anche se i primi sono più vecchi", () => {
    // Cinque errori in 13 minuti: i primi due hanno più di 15 minuti, il blocco no.
    const run = [ago(19), ago(16), ago(12), ago(9), ago(6)];
    expect(stepUpLockedUntil(run, now)?.toISOString()).toBe(
      new Date(ago(6).getTime() + 15 * minute).toISOString(),
    );
    // Per saperlo si leggono gli errori degli ultimi 30 minuti.
    expect(stepUpLookbackStart(now).toISOString()).toBe(ago(30).toISOString());
  });
});

describe('«fino al» di un piano', () => {
  it('un giorno finisce alle 23:59:59 di Città del Messico (UTC−6)', () => {
    expect(platformPeriodEnd('2027-03-31')?.toISOString()).toBe('2027-04-01T05:59:59.999Z');
    expect(platformPeriodEnd(' 2027-03-31 ')?.toISOString()).toBe('2027-04-01T05:59:59.999Z');
  });

  it("un giorno che non esiste, testo o vuoto: null; un istante ISO resta com'è", () => {
    expect(platformPeriodEnd('2027-02-30')).toBeNull();
    expect(platformPeriodEnd('domani')).toBeNull();
    expect(platformPeriodEnd('')).toBeNull();
    expect(platformPeriodEnd('2027-03-31T10:00:00Z')?.toISOString()).toBe(
      '2027-03-31T10:00:00.000Z',
    );
  });
});

describe('i moduli del pannello', () => {
  it('«Cambia piano»: piano, stato, giorno facoltativo e nota', () => {
    const ok = platformPlanSchema.safeParse({
      planCode: 'PROFESSIONAL',
      status: 'ACTIVE',
      until: '2027-03-31',
      extraUsers: ' 2 ',
      note: ' Pago de enero ',
    });
    expect(ok.success).toBe(true);
    expect(ok.data?.until?.toISOString()).toBe('2027-04-01T05:59:59.999Z');
    expect(ok.data?.extraUsers).toBe(2);
    expect(ok.data?.note).toBe('Pago de enero');
    const none = platformPlanSchema.safeParse({
      planCode: 'ESSENTIAL',
      status: 'PILOT',
      until: '',
      extraUsers: '0',
    });
    expect(none.data).toMatchObject({ until: null, extraUsers: 0, note: null });
    expect(
      issues(
        platformPlanSchema.safeParse({
          planCode: 'PLUS',
          status: 'ACTIVE',
          until: '2027-02-30',
          extraUsers: '51',
          note: 'x'.repeat(201),
        }),
      ),
    ).toEqual({
      planCode: 'invalid_option',
      until: 'invalid_date',
      extraUsers: 'out_of_range',
      note: 'too_long',
    });
    expect(
      platformPlanSchema.safeParse({ planCode: 'PREMIUM', status: 'ACTIVE', until: '' }).data,
    ).toMatchObject({ planCode: 'PREMIUM', extraUsers: null });
  });

  it('«Aggiungi crediti»: solo immagini (ADR-104), da 1 a 10.000', () => {
    expect(
      platformCreditsSchema.safeParse({ feature: 'BOUQUET_PREVIEW', units: '100' }).data,
    ).toEqual({ feature: 'BOUQUET_PREVIEW', units: 100, note: null });
    expect(
      issues(platformCreditsSchema.safeParse({ feature: 'PLANT_ASSISTANT', units: '1' })),
    ).toMatchObject({ feature: 'invalid_option' });
    expect(issues(platformCreditsSchema.safeParse({ feature: 'X', units: '0' }))).toEqual({
      feature: 'invalid_option',
      units: 'out_of_range',
    });
    expect(
      issues(platformCreditsSchema.safeParse({ feature: 'BOUQUET_PREVIEW', units: '10001' })),
    ).toEqual({ units: 'out_of_range' });
  });

  it('«Sospendi»: il motivo è obbligatorio', () => {
    expect(issues(platformSuspensionSchema.safeParse({ note: '  ' }))).toEqual({
      note: 'required',
    });
    expect(platformSuspensionSchema.safeParse({ note: 'Abuso' }).data).toEqual({ note: 'Abuso' });
  });

  it('«Riattiva»: la nota è facoltativa, ma corta', () => {
    expect(platformReactivationSchema.safeParse({}).data).toEqual({ note: null });
    expect(platformReactivationSchema.safeParse({ note: ' Aclarado ' }).data).toEqual({
      note: 'Aclarado',
    });
    expect(issues(platformReactivationSchema.safeParse({ note: 'x'.repeat(201) }))).toEqual({
      note: 'too_long',
    });
  });

  it('«Aggiungi a una fioreria»: indirizzo in minuscolo e ruolo mai titolare', () => {
    expect(
      platformMemberSchema.safeParse({ tenantSlug: ' Las-Camelias ', role: 'STAFF' }).data,
    ).toEqual({ tenantSlug: 'las-camelias', role: 'STAFF' });
    expect(
      issues(platformMemberSchema.safeParse({ tenantSlug: 'no valido!', role: 'OWNER' })),
    ).toEqual({ tenantSlug: 'invalid', role: 'invalid_option' });
  });

  it('«Azzera la verifica in due passaggi» solo con «Ho verificato chi è»', () => {
    expect(issues(platformTwoFactorResetSchema.safeParse({}))).toEqual({
      identityChecked: 'consent_required',
    });
    expect(platformTwoFactorResetSchema.safeParse({ identityChecked: 'on' }).success).toBe(true);
  });

  it("«Cerca per email»: in minuscolo; un'email non valida è un errore", () => {
    expect(platformPersonSearchSchema.safeParse({ email: ' Ana@Example.COM ' }).data).toEqual({
      email: 'ana@example.com',
    });
    expect(issues(platformPersonSearchSchema.safeParse({ email: 'ana' }))).toEqual({
      email: 'invalid_email',
    });
  });

  it('un interruttore: quale e se in pausa', () => {
    expect(
      platformSwitchSchema.safeParse({ switchName: 'AI_IMAGES', paused: 'true' }).data,
    ).toEqual({ switchName: 'AI_IMAGES', paused: true });
    expect(platformSwitchSchema.safeParse({ switchName: 'AI_IMAGES' }).data?.paused).toBe(false);
    expect(issues(platformSwitchSchema.safeParse({ switchName: 'EMAILS' }))).toEqual({
      switchName: 'invalid_option',
    });
    // L'interruttore dell'assistente delle piante è uscito (ADR-104).
    expect(issues(platformSwitchSchema.safeParse({ switchName: 'PLANT_ASSISTANT' }))).toEqual({
      switchName: 'invalid_option',
    });
  });

  it("i filtri dall'indirizzo della pagina: valori sconosciuti valgono «tutte»", () => {
    expect(
      parsePlatformShopQuery({ q: ' rosa ', stato: 'SUSPENDED', modo: 'LIVE', pagina: '3' }),
    ).toEqual({ q: 'rosa', status: 'SUSPENDED', mode: 'LIVE', page: 3 });
    expect(parsePlatformShopQuery({ stato: 'X', modo: 1, pagina: '-2' })).toEqual({
      q: '',
      status: null,
      mode: null,
      page: 1,
    });
    expect(parsePlatformShopQuery({ q: 'x'.repeat(200) }).q).toHaveLength(80);
    expect(parsePlatformLogQuery({ tipo: 'security', pagina: '2' })).toEqual({
      kind: 'security',
      page: 2,
    });
    expect(parsePlatformLogQuery({ tipo: 'nope' })).toEqual({ kind: 'all', page: 1 });
  });
});

describe('sospensioni', () => {
  it('una fioreria si sospende solo da attiva e si riattiva solo da sospesa', () => {
    expect(tenantSuspensionProblem('ACTIVE', 'SUSPENDED')).toBeNull();
    expect(tenantSuspensionProblem('ARCHIVED', 'SUSPENDED')).toBe('tenant_not_active');
    expect(tenantSuspensionProblem('SUSPENDED', 'SUSPENDED')).toBe('tenant_not_active');
    expect(tenantSuspensionProblem('SUSPENDED', 'ACTIVE')).toBeNull();
    expect(tenantSuspensionProblem('ACTIVE', 'ACTIVE')).toBe('tenant_not_suspended');
    expect(tenantSuspensionProblem('ARCHIVED', 'ACTIVE')).toBe('tenant_not_suspended');
  });

  it('mai su sé stessi né su un altro amministratore della piattaforma', () => {
    expect(
      platformPersonBlocker({ actorUserId: 'a', targetUserId: 'a', targetIsPlatformAdmin: true }),
    ).toBe('platform_person_self');
    expect(
      platformPersonBlocker({ actorUserId: 'a', targetUserId: 'b', targetIsPlatformAdmin: true }),
    ).toBe('platform_person_admin');
    expect(
      platformPersonBlocker({ actorUserId: 'a', targetUserId: 'b', targetIsPlatformAdmin: false }),
    ).toBeNull();
  });
});

/** Avvisi della piattaforma (ADR-100): soglie della spesa IA e coda ferma. */
describe('avvisi della piattaforma', () => {
  const monthStart = new Date('2026-12-01T00:00:00Z');
  const budget = 50_000_000; // 50 USD
  const spend = (spentMicros: number, budgetMicros = budget) =>
    platformSpendAlert({ kind: 'ai_images_spend', spentMicros, budgetMicros, monthStart });

  it("sotto l'80% del tetto nessun avviso", () => {
    expect(spend(0)).toBeNull();
    expect(spend(39_999_999)).toBeNull();
  });

  it("all'80% esatto un avviso di attenzione, con la chiave del mese", () => {
    expect(spend(40_000_000)).toEqual({
      kind: 'ai_images_spend',
      key: 'ai_images_spend:80:2026-12',
      level: 'warning',
      fields: { threshold: 80, percent: 80, spentUsd: 40, budgetUsd: 50, month: '2026-12' },
    });
  });

  it('al 100% (e oltre) la soglia più alta, come errore', () => {
    const full = spend(50_000_000);
    expect(full?.key).toBe('ai_images_spend:100:2026-12');
    expect(full?.level).toBe('error');
    expect(spend(61_234_567)?.fields).toMatchObject({
      threshold: 100,
      percent: 122,
      spentUsd: 61.23,
    });
  });

  it('senza tetto (funzione spenta) nessun avviso', () => {
    expect(spend(10_000_000, 0)).toBeNull();
  });

  const queue = (input: Partial<Parameters<typeof platformQueueAlert>[0]>) =>
    platformQueueAlert({
      paused: false,
      oldestQueuedMinutes: null,
      stalledRunning: 0,
      day: '2026-12-01',
      ...input,
    });

  it('coda vuota o in attesa da poco: nessun avviso', () => {
    expect(queue({})).toBeNull();
    expect(queue({ oldestQueuedMinutes: PLATFORM_ALERTS.queueStaleMinutes - 1 })).toBeNull();
  });

  it("un'immagine in attesa da un'ora o un lavoro scaduto: un avviso al giorno", () => {
    expect(queue({ oldestQueuedMinutes: 60 })).toEqual({
      kind: 'ai_queue_stuck',
      key: 'ai_queue_stuck:2026-12-01',
      level: 'error',
      fields: { oldestQueuedMinutes: 60, stalledRunning: 0, day: '2026-12-01' },
    });
    expect(queue({ stalledRunning: 2 })?.fields).toMatchObject({ stalledRunning: 2 });
  });

  it('con le immagini in pausa la coda aspetta apposta', () => {
    expect(queue({ paused: true, oldestQueuedMinutes: 600, stalledRunning: 3 })).toBeNull();
  });
});
