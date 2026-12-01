/**
 * I lavori pianificati controllati da Sentry (ADR-100): se non girano o falliscono, Sentry avvisa.
 * La pianificazione è la stessa di `vercel.json` (UTC); un test controlla che non si separino.
 */
export interface CronMonitor {
  readonly slug: string;
  /** La stessa pianificazione di `vercel.json` (UTC). */
  readonly schedule: string;
  /** Su Vercel Hobby il cron parte in un momento qualsiasi dell'ora indicata: 60 minuti di margine. */
  readonly checkinMarginMinutes: number;
  readonly maxRuntimeMinutes: number;
}

/** La manutenzione di ogni giorno (`/api/internal/maintenance`). */
export const DAILY_MAINTENANCE_MONITOR: CronMonitor = {
  slug: 'daily-maintenance',
  schedule: '7 15 * * *',
  checkinMarginMinutes: 60,
  maxRuntimeMinutes: 5,
};
