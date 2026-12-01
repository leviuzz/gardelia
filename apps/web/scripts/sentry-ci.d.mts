/** Tipi di `sentry-ci.mjs` (script Node in JavaScript, usato dai lavori di GitHub e dai test). */

export interface CiMonitor {
  readonly schedule: string;
  readonly checkinMarginMinutes: number;
  readonly maxRuntimeMinutes: number;
}

export const CI_MONITORS: Readonly<Record<'nightly-backup', CiMonitor>>;

export interface CiAlert {
  readonly message: string;
  readonly fingerprint: readonly string[];
}

export const CI_ALERTS: Readonly<Record<'dependency-audit', CiAlert>>;

export interface DsnParts {
  readonly origin: string;
  readonly projectId: string;
  readonly publicKey: string;
}

export type CheckInStatus = 'ok' | 'error';

export function parseDsn(dsn: unknown): DsnParts | null;

export function checkInUrl(dsn: string, monitor: string): string | null;

export function checkInBody(input: {
  readonly status: CheckInStatus;
  readonly environment: string;
  readonly monitor: string;
}): Record<string, unknown>;

export function sendCheckIn(input: {
  readonly dsn: string;
  readonly monitor: string;
  readonly status: CheckInStatus;
  readonly environment: string;
}): Promise<boolean>;

export function eventEnvelope(input: {
  readonly dsn: string;
  readonly event: Record<string, unknown>;
  readonly now?: Date;
}): string;

export function sendEvent(input: {
  readonly dsn: string;
  readonly environment: string;
  readonly message: string;
  readonly level?: 'warning' | 'error' | 'fatal';
  readonly tags?: Readonly<Record<string, string>>;
  readonly fingerprint?: readonly string[];
}): Promise<boolean>;
