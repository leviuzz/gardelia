/**
 * Pannello della piattaforma (ADR-099, decisione del founder del 01/12/2026): l'amministratore della
 * piattaforma (SUPER_ADMIN) legge e modifica dal web; ogni modifica chiede il codice dell'app di
 * autenticazione e va nel registro. Le «Operazioni di piattaforma» su GitHub restano come riserva.
 * Qui le regole pure: il codice a ogni modifica, i moduli, le sospensioni e gli interruttori.
 */
import { z } from 'zod';
import { AI_CREDIT_GRANT_LIMITS } from './ai';
import { PLAN_CODES, PLAN_EXTRA_USERS_MAX, SUBSCRIPTION_STATUSES } from './plans';
import { isValidSlug } from './slug';
import { normalizeTotpCode } from './two-factor';
import {
  checkboxField,
  optionalInteger,
  optionalText,
  requiredInteger,
  requiredText,
  toTrimmedString,
} from './validation';

/** Il codice a ogni modifica: 5 codici sbagliati in 15 minuti bloccano le modifiche per 15 minuti. */
export const PLATFORM_STEP_UP = { maxFailures: 5, windowMinutes: 15 } as const;

/** Nota interna di un'operazione di piattaforma: finisce nel registro, mai dati personali. */
export const PLATFORM_NOTE_MAX_LENGTH = 200;

export const PLATFORM_LIMITS = {
  /** Righe per pagina degli elenchi del pannello. */
  pageSize: 25,
  /** Aprire la stessa scheda va nel registro al massimo una volta ogni 10 minuti. */
  viewLogMinutes: 10,
  /** Ricerca per nome o indirizzo della fioreria. */
  searchMaxLength: 80,
} as const;

/** Da dove arriva un'operazione di piattaforma: è il metadato `via` del registro. */
export const PLATFORM_VIA = ['platform-cli', 'platform-panel'] as const;
export type PlatformVia = (typeof PLATFORM_VIA)[number];

/** Gli interruttori globali del pannello. */
export const PLATFORM_SWITCHES = ['AI_IMAGES', 'PLANT_ASSISTANT'] as const;
export type PlatformSwitch = (typeof PLATFORM_SWITCHES)[number];

/** I crediti che la piattaforma vende alle fiorerie. */
export const PLATFORM_CREDIT_FEATURES = ['BOUQUET_PREVIEW', 'PLANT_ASSISTANT'] as const;
export type PlatformCreditFeature = (typeof PLATFORM_CREDIT_FEATURES)[number];

/** Gli stati e i modi di una fioreria, per i filtri del pannello. */
export const PLATFORM_TENANT_STATUSES = ['ACTIVE', 'SUSPENDED', 'ARCHIVED'] as const;
export type PlatformTenantStatus = (typeof PLATFORM_TENANT_STATUSES)[number];
export const PLATFORM_TENANT_MODES = ['LIVE', 'DEMO'] as const;
export type PlatformTenantMode = (typeof PLATFORM_TENANT_MODES)[number];

/** I ruoli con cui la piattaforma aggiunge una persona a una fioreria (mai titolare). */
export const PLATFORM_MEMBER_ROLES = ['MANAGER', 'STAFF'] as const;

/** Il filtro del registro: tutto, solo la sicurezza, solo le modifiche della piattaforma. */
export const PLATFORM_LOG_KINDS = ['all', 'security', 'changes'] as const;
export type PlatformLogKind = (typeof PLATFORM_LOG_KINDS)[number];

/** Il codice dell'app per una modifica: 6 cifre (spazi ignorati); null se il formato non va. */
export function platformStepUpCode(value: unknown): string | null {
  return typeof value === 'string' ? normalizeTotpCode(value) : null;
}

/** Quanto indietro leggere i codici sbagliati per sapere se le modifiche sono bloccate. */
export function stepUpLookbackStart(now: Date = new Date()): Date {
  return new Date(now.getTime() - 2 * PLATFORM_STEP_UP.windowMinutes * 60_000);
}

/**
 * Fino a quando le modifiche sono bloccate, dagli istanti dei codici sbagliati: 5 errori entro 15
 * minuti bloccano per 15 minuti dall'ultimo di loro; null se non sono bloccate. Durante il blocco il
 * codice non si controlla, quindi non nascono errori nuovi e la fine non si sposta.
 */
export function stepUpLockedUntil(failures: readonly Date[], now: Date = new Date()): Date | null {
  const windowMs = PLATFORM_STEP_UP.windowMinutes * 60_000;
  const span = PLATFORM_STEP_UP.maxFailures - 1;
  const times = failures
    .map((at) => at.getTime())
    .filter((at) => at <= now.getTime())
    .sort((a, b) => a - b);
  let until: number | null = null;
  for (let i = span; i < times.length; i += 1) {
    const last = times[i]!;
    if (last - times[i - span]! > windowMs) continue;
    const end = last + windowMs;
    if (end > now.getTime() && (until === null || end > until)) until = end;
  }
  return until === null ? null : new Date(until);
}

/**
 * «Fino al» di un piano: un giorno (l'accesso finisce alle 23:59:59 di Città del Messico, UTC−6
 * tutto l'anno dal 2022) o un istante ISO 8601 completo; null se il valore non è una data.
 */
export function platformPeriodEnd(value: string): Date | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(trimmed);
  // «2027-02-30» passa il formato ma non è un giorno: Date lo sposterebbe al mese dopo.
  if (dateOnly && !isCalendarDay(trimmed)) return null;
  const parsed = new Date(dateOnly ? `${trimmed}T23:59:59.999-06:00` : trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isCalendarDay(day: string): boolean {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const utc = new Date(Date.UTC(year, month - 1, date));
  return (
    utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === date
  );
}

const noteField = optionalText(PLATFORM_NOTE_MAX_LENGTH);

/** «Cambia piano»: livello, stato, «fino al» facoltativo (un giorno), utenti extra e una nota. */
export const platformPlanSchema = z.object({
  planCode: z.preprocess(toTrimmedString, z.enum(PLAN_CODES, { error: 'invalid_option' })),
  status: z.preprocess(toTrimmedString, z.enum(SUBSCRIPTION_STATUSES, { error: 'invalid_option' })),
  until: z.preprocess(
    toTrimmedString,
    z.string({ error: 'invalid_date' }).transform((value, ctx) => {
      if (value === '') return null;
      const end = /^\d{4}-\d{2}-\d{2}$/.test(value) ? platformPeriodEnd(value) : null;
      if (!end) {
        ctx.addIssue({ code: 'custom', message: 'invalid_date' });
        return z.NEVER;
      }
      return end;
    }),
  ),
  /** Utenti oltre quelli del livello (add-on, D-23): li assegna solo la piattaforma; vuoto = 0. */
  extraUsers: optionalInteger({ min: 0, max: PLAN_EXTRA_USERS_MAX }),
  note: noteField,
});
export type PlatformPlanInput = z.infer<typeof platformPlanSchema>;

/** «Aggiungi crediti»: immagini con l'IA o domande dell'Asistente de plantas. */
export const platformCreditsSchema = z.object({
  feature: z.preprocess(
    toTrimmedString,
    z.enum(PLATFORM_CREDIT_FEATURES, { error: 'invalid_option' }),
  ),
  units: requiredInteger({ min: AI_CREDIT_GRANT_LIMITS.min, max: AI_CREDIT_GRANT_LIMITS.max }),
  note: noteField,
});
export type PlatformCreditsInput = z.infer<typeof platformCreditsSchema>;

/** «Sospendi»: il motivo, solo per il registro (la fioreria o la persona non lo vede). */
export const platformSuspensionSchema = z.object({
  note: requiredText(PLATFORM_NOTE_MAX_LENGTH),
});
export type PlatformSuspensionInput = z.infer<typeof platformSuspensionSchema>;

/** «Riattiva»: una nota facoltativa, solo per il registro. */
export const platformReactivationSchema = z.object({ note: noteField });
export type PlatformReactivationInput = z.infer<typeof platformReactivationSchema>;

/** «Aggiungi a una fioreria»: l'indirizzo della fioreria e il ruolo. */
export const platformMemberSchema = z.object({
  tenantSlug: z.preprocess(
    (value) => {
      const trimmed = toTrimmedString(value);
      return typeof trimmed === 'string' ? trimmed.toLowerCase() : trimmed;
    },
    z
      .string({ error: 'required' })
      .min(1, { error: 'required' })
      .refine(isValidSlug, { error: 'invalid' }),
  ),
  role: z.preprocess(toTrimmedString, z.enum(PLATFORM_MEMBER_ROLES, { error: 'invalid_option' })),
});
export type PlatformMemberInput = z.infer<typeof platformMemberSchema>;

/** «Azzera la verifica in due passaggi»: solo dopo aver verificato chi è la persona. */
export const platformTwoFactorResetSchema = z.object({
  identityChecked: checkboxField().refine((value) => value, { error: 'consent_required' }),
});

/** «Cerca per email»: l'email non va mai nell'indirizzo della pagina. */
export const platformPersonSearchSchema = z.object({
  email: z.preprocess(
    (value) => {
      const trimmed = toTrimmedString(value);
      return typeof trimmed === 'string' ? trimmed.toLowerCase() : trimmed;
    },
    z.email({ error: 'invalid_email' }).max(254, { error: 'too_long' }),
  ),
});

/** Un interruttore: quale e se metterlo in pausa. */
export const platformSwitchSchema = z.object({
  switchName: z.preprocess(toTrimmedString, z.enum(PLATFORM_SWITCHES, { error: 'invalid_option' })),
  paused: checkboxField(),
});
export type PlatformSwitchInput = z.infer<typeof platformSwitchSchema>;

function pageNumber(value: unknown): number {
  const parsed = typeof value === 'string' ? Number(value) : NaN;
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 10_000 ? parsed : 1;
}

function oneOf<T extends string>(options: readonly T[], value: unknown): T | null {
  return options.find((option) => option === value) ?? null;
}

/** I filtri dell'elenco delle fiorerie dall'URL: valori sconosciuti valgono «tutte». */
export function parsePlatformShopQuery(raw: Record<string, unknown>): {
  readonly q: string;
  readonly status: PlatformTenantStatus | null;
  readonly mode: PlatformTenantMode | null;
  readonly page: number;
} {
  const q = typeof raw.q === 'string' ? raw.q.trim().slice(0, PLATFORM_LIMITS.searchMaxLength) : '';
  return {
    q,
    status: oneOf(PLATFORM_TENANT_STATUSES, raw.stato),
    mode: oneOf(PLATFORM_TENANT_MODES, raw.modo),
    page: pageNumber(raw.pagina),
  };
}

/** Il filtro del registro dall'URL: sconosciuto vale «Tutto». */
export function parsePlatformLogQuery(raw: Record<string, unknown>): {
  readonly kind: PlatformLogKind;
  readonly page: number;
} {
  return { kind: oneOf(PLATFORM_LOG_KINDS, raw.tipo) ?? 'all', page: pageNumber(raw.pagina) };
}

/** Sospendere o riattivare una fioreria: solo da attiva a sospesa e da sospesa ad attiva. */
export function tenantSuspensionProblem(
  current: PlatformTenantStatus,
  next: 'SUSPENDED' | 'ACTIVE',
): 'tenant_not_active' | 'tenant_not_suspended' | null {
  if (next === 'SUSPENDED') return current === 'ACTIVE' ? null : 'tenant_not_active';
  return current === 'SUSPENDED' ? null : 'tenant_not_suspended';
}

/**
 * Su chi il pannello non agisce (sospendere, azzerare la verifica in due passaggi): mai su sé
 * stessi, mai su un altro amministratore della piattaforma.
 */
export function platformPersonBlocker(input: {
  readonly actorUserId: string;
  readonly targetUserId: string;
  readonly targetIsPlatformAdmin: boolean;
}): 'platform_person_self' | 'platform_person_admin' | null {
  if (input.actorUserId === input.targetUserId) return 'platform_person_self';
  return input.targetIsPlatformAdmin ? 'platform_person_admin' : null;
}

/**
 * Avvisi della piattaforma (ADR-100): la manutenzione di ogni giorno guarda la spesa IA del mese
 * (immagini e assistente, contro i tetti della piattaforma) e la coda delle immagini. Un avviso
 * diventa un problema su Sentry, raggruppato per chiave: uno per soglia e mese per la spesa, uno al
 * giorno per la coda. Qui solo le regole; i numeri li legge il lavoro.
 */
export const PLATFORM_ALERTS = {
  /** Percentuali del tetto mensile che fanno scattare l'avviso (dalla più bassa). */
  spendThresholds: [80, 100],
  /** La coda è ferma con un'immagine in attesa o un lavoro scaduto da almeno 60 minuti. */
  queueStaleMinutes: 60,
} as const;

export type PlatformSpendAlertKind = 'ai_images_spend' | 'plant_assistant_spend';
export type PlatformAlertKind = PlatformSpendAlertKind | 'ai_queue_stuck';

export interface PlatformAlert {
  readonly kind: PlatformAlertKind;
  /** Raggruppa gli eventi uguali: tipo, soglia e periodo (es. `ai_images_spend:80:2026-12`). */
  readonly key: string;
  readonly level: 'warning' | 'error';
  /** Solo numeri e codici: niente nomi né fiorerie. */
  readonly fields: Readonly<Record<string, string | number>>;
}

/** Il mese dei tetti (UTC) come `AAAA-MM`. */
function alertMonth(monthStart: Date): string {
  return monthStart.toISOString().slice(0, 7);
}

/**
 * La soglia più alta superata dalla spesa del mese (in micro-USD), o nessun avviso. Senza tetto
 * (0: la funzione è spenta) o senza spesa non c'è niente da dire. Il confronto è fra interi.
 */
export function platformSpendAlert(input: {
  readonly kind: PlatformSpendAlertKind;
  readonly spentMicros: number;
  readonly budgetMicros: number;
  readonly monthStart: Date;
}): PlatformAlert | null {
  const { spentMicros, budgetMicros } = input;
  if (!(budgetMicros > 0) || !(spentMicros > 0)) return null;
  let threshold: number | null = null;
  for (const candidate of PLATFORM_ALERTS.spendThresholds) {
    if (spentMicros * 100 >= candidate * budgetMicros) threshold = candidate;
  }
  if (threshold === null) return null;
  const month = alertMonth(input.monthStart);
  return {
    kind: input.kind,
    key: `${input.kind}:${threshold}:${month}`,
    level: threshold >= 100 ? 'error' : 'warning',
    fields: {
      threshold,
      percent: Math.floor((spentMicros * 100) / budgetMicros),
      spentUsd: Math.round(spentMicros / 10_000) / 100,
      budgetUsd: Math.round(budgetMicros / 10_000) / 100,
      month,
    },
  };
}

/**
 * La coda delle immagini ferma: un'immagine in attesa da almeno 60 minuti o un lavoro in corso con
 * il turno scaduto da almeno 60 minuti. Con le immagini in pausa (interruttore del pannello) la coda
 * aspetta apposta: nessun avviso.
 */
export function platformQueueAlert(input: {
  readonly paused: boolean;
  readonly oldestQueuedMinutes: number | null;
  readonly stalledRunning: number;
  /** Il giorno del controllo (UTC) come `AAAA-MM-GG`. */
  readonly day: string;
}): PlatformAlert | null {
  if (input.paused) return null;
  const oldest = input.oldestQueuedMinutes ?? 0;
  if (oldest < PLATFORM_ALERTS.queueStaleMinutes && input.stalledRunning <= 0) return null;
  return {
    kind: 'ai_queue_stuck',
    key: `ai_queue_stuck:${input.day}`,
    level: 'error',
    fields: {
      oldestQueuedMinutes: Math.floor(oldest),
      stalledRunning: input.stalledRunning,
      day: input.day,
    },
  };
}
