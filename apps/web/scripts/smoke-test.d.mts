/** Tipi di `smoke-test.mjs` (script Node in JavaScript, usato dal lavoro di GitHub e dai test). */

export function securityHeaderProblems(
  headers: Headers,
  options: { readonly https: boolean },
): string[];

export function hasNoindexMeta(html: string): boolean;

export function robotsDisallowsAll(text: string): boolean;

export function healthIsOk(status: number, body: unknown): boolean;

export function runSmokeTest(
  baseUrl: string,
  options?: {
    readonly expectIndexing?: boolean;
    readonly healthAttempts?: number;
    readonly healthDelayMs?: number;
  },
): Promise<string[]>;
