/**
 * Su Vercel una funzione può fermarsi appena ha risposto: `keepAliveUntil` la tiene viva finché
 * `task` non finisce (lo stesso aggancio di `waitUntil` di `@vercel/functions`). Fuori da Vercel
 * (in locale, nei test) non fa niente: il processo resta acceso da solo.
 */
interface VercelRequestContext {
  readonly waitUntil?: (task: Promise<unknown>) => void;
}

const REQUEST_CONTEXT = Symbol.for('@vercel/request-context');

export function keepAliveUntil(task: Promise<unknown>): void {
  const store = (globalThis as Record<symbol, unknown>)[REQUEST_CONTEXT] as
    { readonly get?: () => VercelRequestContext | undefined } | undefined;
  store?.get?.()?.waitUntil?.(task);
}
