import { describe, expect, it } from 'vitest';
import { namespacedKey } from '@/lib/actions';
import es from '../messages/es-MX.json';
import en from '../messages/en-US.json';
import it_ from '../messages/it-IT.json';

/**
 * La pausa dei contratti di Floral Care (ADR-097): ogni codice d'errore trova il suo testo nelle
 * tre lingue (con la regola di `translateFieldErrors` e `actionError`).
 */
function has(messages: unknown, path: string): boolean {
  let node: unknown = messages;
  for (const segment of path.split('.')) {
    if (typeof node !== 'object' || node === null || !(segment in node)) return false;
    node = (node as Record<string, unknown>)[segment];
  }
  return typeof node === 'string';
}

function resolves(messages: unknown, code: string): boolean {
  const validation = namespacedKey(code, 'validation');
  const conflict = namespacedKey(code, 'conflict');
  return (
    has(messages, `validation.${code}`) ||
    has(messages, `errors.conflict.${code}`) ||
    (validation !== null && has(messages, validation)) ||
    (conflict !== null && has(messages, conflict))
  );
}

/** I problemi del modulo (`carePauseProblem`), i conflitti dei servizi e il giorno in pausa. */
const CODES = [
  'care_pause_past',
  'care_pause_too_far',
  'care_pause_after_end',
  'care_pause_after_visit',
  'care_pause_until_before_start',
  'care_pause_too_long',
  'care_pause_exists',
  'care_pause_none',
  'care_pause_extra_visit',
  'care_pause_schedule',
  'care_date_paused',
];

describe('i testi della pausa di Floral Care', () => {
  it.each(CODES)('%s ha il suo testo nelle tre lingue', (code) => {
    expect(resolves(es, code)).toBe(true);
    expect(resolves(it_, code)).toBe(true);
    expect(resolves(en, code)).toBe(true);
  });

  it('i messaggi della pausa, delle visite extra e dei giorni chiusi', () => {
    for (const messages of [es, it_, en]) {
      for (const key of [
        'care.pause.extras',
        'care.pause.paused',
        'care.pause.resumed',
        'care.pause.cancelled',
        'care.slots.cancelledByBlock',
        'activity.customer_subscription.care_paused',
        'activity.customer_subscription.care_resumed',
      ]) {
        expect(has(messages, key), key).toBe(true);
      }
    }
  });
});
