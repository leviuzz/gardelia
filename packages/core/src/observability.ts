/**
 * Osservabilità (ADR-100): gli errori del server e gli avvisi della piattaforma passano da un
 * «reporter» registrato all'avvio dell'app (Sentry nel web). Senza reporter non parte niente: test,
 * CLI e sviluppo restano come prima.
 *
 * Il logger (`logger.ts`) inoltra al reporter le righe `error` e `fatal` e le righe `warn` con il
 * campo `alert` (gli avvisi della piattaforma). Così ogni `logger.error` del codice arriva anche su
 * Sentry, una volta sola, con gli stessi campi della riga di log.
 *
 * Privacy: il repository è pubblico e Sentry è un fornitore esterno. Prima dell'invio si tolgono
 * email, telefoni, token, cookie, IP e testi liberi: le funzioni pure sono nel dominio
 * (`privacy-scrub.ts`, usate anche nel browser); qui i campi delle righe di log passano da
 * `reportFieldsOf`. Si tengono gli ID, come nei log.
 */

import { isDeniedKey, isIdentifierKey, scrubText } from '@floral/domain';

export type ReportLevel = 'warning' | 'error' | 'fatal';
export type ReportFieldValue = string | number | boolean | null;

/** Un errore o un avviso pronto per il reporter: i campi sono già ripuliti. */
export interface ErrorReport {
  readonly level: ReportLevel;
  readonly message: string;
  /** L'errore originale: lo ripulisce `scrubEvent` quando il reporter ne fa un evento. */
  readonly error?: unknown;
  readonly fields: Readonly<Record<string, ReportFieldValue>>;
  /** Per gli avvisi: raggruppa gli eventi uguali (un problema per soglia e periodo). */
  readonly fingerprint?: readonly string[];
}

export type ErrorReporter = (report: ErrorReport) => void;

interface ReporterState {
  reporter: ErrorReporter | null;
  reporting: boolean;
}

/**
 * Il reporter sta su `globalThis`: Next.js carica questo modulo in più pacchetti dello stesso
 * processo (l'avvio, le pagine, le azioni, le rotte) e il reporter registrato all'avvio deve valere
 * per tutti, come il segnale dei lavori IA (`ai/signal.ts`). In un modulo e basta lo vedrebbe solo
 * la copia dell'avvio: gli errori delle pagine e dei lavori non arriverebbero.
 */
const holder = globalThis as typeof globalThis & { __floralErrorReporter?: ReporterState };
const state = (holder.__floralErrorReporter ??= { reporter: null, reporting: false });

/** Registra (o toglie, con `null`) chi riceve gli errori. Lo chiama l'avvio del web. */
export function setErrorReporter(next: ErrorReporter | null): void {
  state.reporter = next;
}

/** C'è qualcuno che riceve gli errori? */
export function hasErrorReporter(): boolean {
  return state.reporter !== null;
}

/**
 * Manda un rapporto al reporter. Non fallisce mai: un problema del reporter non deve rompere chi
 * scrive il log. Un rapporto partito mentre se ne manda un altro (il reporter che logga) si salta.
 */
export function reportError(report: ErrorReport): void {
  const reporter = state.reporter;
  if (!reporter || state.reporting) return;
  state.reporting = true;
  try {
    reporter(report);
  } catch {
    // Il reporter non deve mai far fallire l'app: l'errore resta comunque nella riga di log.
  } finally {
    state.reporting = false;
  }
}

const PINO_WARN = 40;
const PINO_ERROR = 50;
const PINO_FATAL = 60;
const MAX_FIELDS = 30;
const MAX_FIELD_LENGTH = 200;
const MAX_MESSAGE_LENGTH = 500;

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/**
 * I campi di una riga di log pronti per il reporter: solo valori semplici, mai chiavi vietate, le
 * stringhe ripulite e accorciate. Gli identificativi restano com'erano.
 */
export function reportFieldsOf(
  fields: Readonly<Record<string, unknown>>,
): Record<string, ReportFieldValue> {
  const out: Record<string, ReportFieldValue> = {};
  let count = 0;
  for (const [key, value] of Object.entries(fields)) {
    if (count >= MAX_FIELDS) break;
    if (key === 'msg' || isDeniedKey(key)) continue;
    // L'errore va a parte (diventa l'eccezione); un `error` scritto come codice resta un campo.
    if ((key === 'err' || key === 'error') && typeof value === 'object' && value !== null) continue;
    let kept: ReportFieldValue | undefined;
    if (value === null || typeof value === 'boolean') kept = value;
    else if (typeof value === 'number') kept = Number.isFinite(value) ? value : null;
    else if (typeof value === 'bigint') kept = Number(value);
    else if (value instanceof Date)
      kept = Number.isNaN(value.getTime()) ? null : value.toISOString();
    else if (typeof value === 'string') {
      kept = isIdentifierKey(key)
        ? truncate(value, MAX_FIELD_LENGTH)
        : truncate(scrubText(value), MAX_FIELD_LENGTH);
    }
    if (kept === undefined) continue;
    out[key] = kept;
    count += 1;
  }
  return out;
}

function errorOf(value: unknown): unknown {
  return value instanceof Error || (typeof value === 'object' && value !== null)
    ? value
    : undefined;
}

/**
 * Dalla chiamata del logger (gli argomenti di pino) al rapporto: `logger.error({ err, ... }, msg)`,
 * `logger.error(err, msg)` o `logger.error(msg)`. Le righe `warn` passano solo con `alert` (gli
 * avvisi della piattaforma), raggruppate per `alertKey`.
 */
export function reportFromLogCall(level: number, args: readonly unknown[]): ErrorReport | null {
  if (level < PINO_WARN) return null;
  const [first, second] = args;
  let fields: Record<string, unknown> = {};
  let error: unknown;
  let message: string | undefined;
  if (first instanceof Error) {
    error = first;
    message = typeof second === 'string' ? second : first.message;
  } else if (typeof first === 'object' && first !== null) {
    fields = first as Record<string, unknown>;
    error = errorOf(fields.err) ?? errorOf(fields.error);
    message = typeof second === 'string' ? second : undefined;
  } else if (typeof first === 'string') {
    message = first;
  }

  const alert = typeof fields.alert === 'string' ? fields.alert : undefined;
  if (level < PINO_ERROR && !alert) return null;
  const reportLevel: ReportLevel =
    level >= PINO_FATAL ? 'fatal' : level >= PINO_ERROR ? 'error' : 'warning';
  const alertKey = typeof fields.alertKey === 'string' ? fields.alertKey : alert;
  const text = scrubText(
    message ?? (error instanceof Error ? error.message : undefined) ?? 'errore senza messaggio',
  );
  return {
    level: reportLevel,
    message: truncate(text, MAX_MESSAGE_LENGTH),
    ...(error === undefined ? {} : { error }),
    fields: reportFieldsOf(fields),
    ...(alertKey ? { fingerprint: ['platform-alert', alertKey] } : {}),
  };
}

/** Il ponte del logger: se c'è un reporter, la chiamata diventa un rapporto. */
export function forwardLogToReporter(level: number, args: readonly unknown[]): void {
  if (!state.reporter || state.reporting) return;
  let report: ErrorReport | null = null;
  try {
    report = reportFromLogCall(level, args);
  } catch {
    return;
  }
  if (report) reportError(report);
}
