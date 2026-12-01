/**
 * Aiuti puri delle pagine del pannello della piattaforma (ADR-099): nessuna dipendenza dal server,
 * così si provano senza Next.js né database.
 */
import { formatMoney } from '@floral/domain';

/**
 * Il fuso delle ore mostrate nel pannello (registro, blocco dei 15 minuti): Città del Messico, come
 * il «fino al» dei piani (`platformPeriodEnd`) e la lingua di riferimento del mercato.
 */
export const PLATFORM_TIME_ZONE = 'America/Mexico_City';

/**
 * Il fuso del mese dei tetti di spesa dell'IA: comincia a mezzanotte UTC del primo del mese
 * (`budgetMonthStart` del core). Si mostra in UTC: nel fuso del Messico sarebbe il giorno prima
 * («Dal 30 novembre» per la spesa di dicembre).
 */
export const BUDGET_TIME_ZONE = 'UTC';

/**
 * L'ultimo istante di un periodo che finisce «escluso» (`aiQuotaPeriod`: la fine è l'inizio del
 * mese dopo), da mostrare come ultimo giorno: un millisecondo prima della fine.
 */
export function periodLastInstant(endExclusive: Date): Date {
  return new Date(endExclusive.getTime() - 1);
}

/**
 * Il giorno di un istante nel fuso del Messico, come lo vuole un campo `type="date"`
 * («2027-01-31»): il «fino al» di un piano si sceglie a giorni e finisce alle 23:59 di quel giorno.
 */
export function platformDateInputValue(at: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: PLATFORM_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const part = (type: 'year' | 'month' | 'day') =>
    parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Micro-dollari (la spesa dell'IA) → centesimi interi: solo per mostrarli, arrotondati. */
export function usdCentsFromMicros(micros: number): number {
  return Math.round(micros / 10_000);
}

/** Una spesa in micro-dollari scritta in dollari («US$12.34» o «12,34 USD», secondo la lingua). */
export function formatUsdFromMicros(micros: number, locale: string): string {
  return formatMoney(usdCentsFromMicros(Math.max(0, micros)), 'USD', locale);
}

/**
 * Quanto del tetto del mese è già speso, in percentuale intera (0–100, per la barra); null senza
 * tetto (0 = l'IA non si usa).
 */
export function spendPercent(spentMicros: number, budgetMicros: number): number | null {
  if (budgetMicros <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((spentMicros * 100) / budgetMicros)));
}

/**
 * La chiave del testo di un'azione del registro (`platform.log.actions.<azione>`, annidata come
 * l'azione: `platform.log.actions.tenant.suspended`); null se l'azione non ha un testo (la pagina
 * mostra quello generico con il codice dell'azione).
 */
export function platformLogActionKey(action: string, has: (key: string) => boolean): string | null {
  if (!/^[a-z_]+(\.[a-z_]+)+$/.test(action)) return null;
  const key = `platform.log.actions.${action}`;
  return has(key) ? key : null;
}

/** La nota di una riga del registro (motivo di una sospensione, nota di un piano), se c'è. */
export function platformLogNote(metadata: Readonly<Record<string, unknown>>): string | null {
  const note = metadata.note;
  return typeof note === 'string' && note.trim() !== '' ? note.trim() : null;
}
